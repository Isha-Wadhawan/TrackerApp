// server.js
// Backend for FD Tracker — CRUD + next-month interest + stats
import express from 'express';
import mongoose from 'mongoose';
import cors from 'cors';
import dotenv from 'dotenv';

dotenv.config();

const app = express();
app.use(cors());
app.use(express.json());

// Connect to MongoDB
mongoose.connect(process.env.MONGO_URI, {
  useNewUrlParser: true,
  useUnifiedTopology: true,
})
  .then(() => console.log('✅ MongoDB connected'))
  .catch((err) => console.error('❌ MongoDB connection error:', err));

// FD Schema
const fdSchema = new mongoose.Schema({
  name: { type: String, required: true },
  principal: { type: Number, required: true },
  ratePercent: { type: Number, required: true }, // annual percent
  startDate: { type: Date, required: true },
  tenureYears: { type: Number, required: true },
  frequency: { type: String, enum: ['monthly', 'quarterly', 'yearly'], default: 'quarterly' }
}, { timestamps: true });

const FD = mongoose.model('FD', fdSchema);

// ----------------- Helper functions -----------------
const monthsBetween = (start, end) => {
  return (end.getFullYear() - start.getFullYear()) * 12 + (end.getMonth() - start.getMonth()) - (end.getDate() < start.getDate() ? 1 : 0);
};

const quartersBetween = (start, end) => {
  const months = monthsBetween(start, end);
  return Math.max(0, Math.floor(months / 3));
};

const yearsBetween = (start, end) => {
  return Math.max(0, end.getFullYear() - start.getFullYear() - (end.getMonth() < start.getMonth() || (end.getMonth() === start.getMonth() && end.getDate() < start.getDate()) ? 1 : 0));
};

// Return true if monthIndex (0-11) is a quarter payout month (Mar, Jun, Sep, Dec)
const isQuarterPayoutMonth = (monthIndex) => [2, 5, 8, 11].includes(monthIndex);

// Given an FD and a target month (0-11) and year, compute expected payout amount in that month
function payoutInMonth(fd, monthIndex, year) {
  // annual rate decimal
  const annualRate = fd.ratePercent / 100;
  const principal = fd.principal;

  if (fd.frequency === 'monthly') {
    // monthly payout every month
    return principal * (annualRate / 12);
  } else if (fd.frequency === 'quarterly') {
    // quarterly payout only in quarter months
    if (isQuarterPayoutMonth(monthIndex)) {
      return principal * (annualRate / 4);
    }
    return 0;
  } else if (fd.frequency === 'yearly') {
    // yearly payout on anniversary month (month of startDate)
    const startMonth = new Date(fd.startDate).getMonth();
    if (monthIndex === startMonth) {
      return principal * annualRate;
    }
    return 0;
  }
  return 0;
}

// ----------------- Routes -----------------

// GET all FDs
app.get('/fds', async (req, res) => {
  try {
    const fds = await FD.find().sort({ createdAt: -1 });
    res.json(fds);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Create FD (store frequency too)
app.post('/fds', async (req, res) => {
  try {
    const { name, principal, ratePercent, startDate, tenureYears, frequency } = req.body;

    if (!name || principal == null || ratePercent == null || !startDate || tenureYears == null) {
      return res.status(400).json({ error: 'Missing required fields' });
    }

    // ensure frequency has default if not provided
    const freq = frequency || 'quarterly';

    const fd = new FD({
      name,
      principal,
      ratePercent,
      startDate: new Date(startDate),
      tenureYears,
      frequency: freq
    });

    await fd.save();
    res.status(201).json(fd);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Delete FD
app.delete('/fds/:id', async (req, res) => {
  try {
    await FD.findByIdAndDelete(req.params.id);
    res.json({ message: 'FD deleted' });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Next-month total interest
app.get('/fds/next-month-interest', async (req, res) => {
  try {
    const fds = await FD.find();
    let totalNextMonthInterest = 0;

    const now = new Date();
    const nextMonthDate = new Date(now.getFullYear(), now.getMonth() + 1, 1);
    const nextMonthIndex = nextMonthDate.getMonth();
    const nextMonthYear = nextMonthDate.getFullYear();

    fds.forEach(fd => {
      const payout = payoutInMonth(fd, nextMonthIndex, nextMonthYear);
      totalNextMonthInterest += payout;
    });

    res.json({ totalNextMonthInterest }); // raw number
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Stats endpoint for dashboard
app.get('/fds/stats', async (req, res) => {
  try {
    const fds = await FD.find();

    const now = new Date();
    const currentYear = now.getFullYear();
    const monthsLeftThisYear = 11 - now.getMonth();

    let totalPrincipal = 0;
    let interestTillNow = 0; // accrued up to today (approx using payouts occurred)
    let interestByYearEnd = 0; // predicted interest from now to year end (inclusive of remaining payouts this year)
    let monthlyBreakdown = Array(12).fill(0); // for current year months 0..11
    let fdCount = fds.length;

    fds.forEach(fd => {
      totalPrincipal += fd.principal;

      const start = new Date(fd.startDate);
      // interestTillNow:
      if (fd.frequency === 'monthly') {
        const monthsElapsed = Math.max(0, monthsBetween(start, now));
        interestTillNow += fd.principal * (fd.ratePercent / 100) / 12 * monthsElapsed;
      } else if (fd.frequency === 'quarterly') {
        const quartersElapsed = quartersBetween(start, now);
        interestTillNow += fd.principal * (fd.ratePercent / 100) / 4 * quartersElapsed;
      } else if (fd.frequency === 'yearly') {
        const yearsElapsed = yearsBetween(start, now);
        interestTillNow += fd.principal * (fd.ratePercent / 100) * yearsElapsed;
      }

      // monthlyBreakdown for all months this year
      for (let m = 0; m < 12; m++) {
        monthlyBreakdown[m] += payoutInMonth(fd, m, currentYear);
      }

      // interestByYearEnd = sum of payouts from now (inclusive of current month if payout) until Dec
      let sumRemaining = 0;
      for (let m = now.getMonth(); m < 12; m++) {
        sumRemaining += payoutInMonth(fd, m, currentYear);
      }
      interestByYearEnd += sumRemaining;
    });

    // Round numbers to two decimals for cleaner delivery
    const round2 = (v) => Math.round((v + Number.EPSILON) * 100) / 100;

    res.json({
      totalPrincipal: round2(totalPrincipal),
      interestTillNow: round2(interestTillNow),
      interestByYearEnd: round2(interestByYearEnd),
      monthlyBreakdown: monthlyBreakdown.map(round2),
      fdCount
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Start server
const PORT = process.env.PORT || 5000;
app.listen(PORT, () => console.log(`🚀 Server running on port ${PORT}`));
