const express = require('express');
const session = require('express-session');
const mysql = require('mysql2/promise');
const bcrypt = require('bcryptjs');
const nodemailer = require('nodemailer');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
require('dotenv').config();

const app = express();
const PORT = process.env.PORT || 3000;

// Ensure uploads directory exists
const uploadDir = path.join(__dirname, 'public', 'uploads');
if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir, { recursive: true });
}

// MySQL pool connection
const dbConfig = {
  host: process.env.DB_HOST || 'localhost',
  user: process.env.DB_USER || 'root',
  password: process.env.DB_PASSWORD || '',
  database: process.env.DB_NAME || 'scheduler_db',
  waitForConnections: true,
  connectionLimit: 10,
  queueLimit: 0
};

let pool;
async function initDb() {
  try {
    pool = mysql.createPool(dbConfig);
    // Test connection
    const conn = await pool.getConnection();
    console.log('Successfully connected to MySQL database.');
    conn.release();
  } catch (err) {
    console.error('Database connection failed. Ensure MySQL is running and credentials in .env are correct.', err);
    process.exit(1);
  }
}
initDb();

// Session setup
app.use(session({
  secret: process.env.SESSION_SECRET || 'scheduler_super_secret_key_123',
  resave: false,
  saveUninitialized: false,
  cookie: {
    maxAge: 1000 * 60 * 60 * 24, // 1 day
    secure: false // Set to true if running HTTPS
  }
}));

// Body parser
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Serve static frontend assets
app.use(express.static(path.join(__dirname, 'public')));

// Nodemailer config
let transporter = null;
if (process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS) {
  transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: parseInt(process.env.SMTP_PORT) || 587,
    secure: process.env.SMTP_SECURE === 'true',
    auth: {
      user: process.env.SMTP_USER,
      pass: process.env.SMTP_PASS
    }
  });
}

// Multer storage for diary uploads
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, uploadDir);
  },
  filename: (req, file, cb) => {
    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1e9);
    cb(null, uniqueSuffix + path.extname(file.originalname));
  }
});

const upload = multer({
  storage: storage,
  limits: { fileSize: 50 * 1024 * 1024 } // 50MB limit
});

// Time Helpers
function getLocalDateString(date) {
  const offset = date.getTimezoneOffset();
  const localDate = new Date(date.getTime() - (offset * 60 * 1000));
  return localDate.toISOString().split('T')[0];
}

function getLocalTimeString(date) {
  return date.toTimeString().split(' ')[0]; // "HH:MM:SS"
}

// Helper: Generate OTP code
function generateOTP() {
  return Math.floor(100000 + Math.random() * 900000).toString();
}

// Helper: Send OTP
async function sendOTPEmail(email, code, type) {
  const subject = `Scheduler Verification Code - ${type.toUpperCase()}`;
  const htmlContent = `
    <div style="font-family: Arial, sans-serif; padding: 20px; color: #333; max-width: 600px; margin: 0 auto; border: 1px solid #ddd; border-radius: 8px;">
      <h2 style="color: #6366f1;">Scheduler Account Security</h2>
      <p>You requested a verification code for: <strong>${type.replace('_', ' ')}</strong>.</p>
      <div style="background-color: #f3f4f6; padding: 15px; text-align: center; font-size: 24px; font-weight: bold; letter-spacing: 4px; border-radius: 6px; margin: 20px 0; color: #4f46e5;">
        ${code}
      </div>
      <p style="font-size: 13px; color: #666;">This code is valid for 5 minutes. If you did not make this request, please ignore this email.</p>
    </div>
  `;

  console.log(`[OTP DEBUG] Sent verification OTP code: ${code} to ${email} (Purpose: ${type})`);

  if (transporter) {
    try {
      await transporter.sendMail({
        from: `"Scheduler Team" <${process.env.SMTP_USER}>`,
        to: email,
        subject: subject,
        html: htmlContent
      });
      return true;
    } catch (err) {
      console.error('Nodemailer failed to send email. Falling back to debug log only.', err);
      return false;
    }
  }
  return false;
}

// Middleware: Authenticate Session
function isAuthenticated(req, res, next) {
  if (req.session && req.session.userId) {
    return next();
  }
  res.status(401).json({ error: 'Unauthorized. Please sign in.' });
}

// ==========================================
// AUTHENTICATION API
// ==========================================

// Route: Get current user session
app.get('/api/auth/session', (req, res) => {
  if (req.session && req.session.userId) {
    res.json({ user: { id: req.session.userId, username: req.session.username, email: req.session.email } });
  } else {
    res.json({ user: null });
  }
});

// Route: Send OTP
app.post('/api/auth/send-otp', async (req, res) => {
  const { email, type } = req.body;
  if (!email) {
    return res.status(400).json({ error: 'Email address is required.' });
  }
  const validTypes = ['register', 'email_update', 'password_update'];
  if (!validTypes.includes(type)) {
    return res.status(400).json({ error: 'Invalid verification type.' });
  }

  try {
    // If registration, verify email is not already taken
    if (type === 'register') {
      const [rows] = await pool.query('SELECT id FROM users WHERE email = ?', [email]);
      if (rows.length > 0) {
        return res.status(400).json({ error: 'An account with this email already exists.' });
      }
    }

    const code = generateOTP();
    const expiresAt = new Date(Date.now() + 5 * 60 * 1000); // 5 minutes validity

    // Store in DB
    await pool.query(
      'INSERT INTO otp_verifications (email, code, type, expires_at) VALUES (?, ?, ?, ?)',
      [email, code, type, expiresAt]
    );

    const sent = await sendOTPEmail(email, code, type);

    // Provide debug header & body field if SMTP is not configured
    res.set('X-Debug-OTP', code);
    res.json({
      success: true,
      message: sent ? 'OTP sent successfully to your email.' : 'OTP generated (SMTP not configured, OTP logged in console/header).',
      debugOtp: !sent ? code : undefined // returned in development mode for easy registration
    });

  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'An error occurred while generating OTP.' });
  }
});

// Route: Register
app.post('/api/auth/register', async (req, res) => {
  const { username, email, password, otp } = req.body;
  if (!username || !email || !password || !otp) {
    return res.status(400).json({ error: 'All fields (username, email, password, OTP) are required.' });
  }

  try {
    // Verify OTP
    const [otpRows] = await pool.query(
      'SELECT id FROM otp_verifications WHERE email = ? AND code = ? AND type = "register" AND expires_at > NOW() ORDER BY created_at DESC LIMIT 1',
      [email, otp]
    );

    if (otpRows.length === 0) {
      return res.status(400).json({ error: 'Invalid or expired OTP verification code.' });
    }

    // Double check email availability
    const [userRows] = await pool.query('SELECT id FROM users WHERE email = ?', [email]);
    if (userRows.length > 0) {
      return res.status(400).json({ error: 'Email already registered.' });
    }

    // Hash password
    const passwordHash = await bcrypt.hash(password, 10);

    // Insert user
    const [result] = await pool.query(
      'INSERT INTO users (username, email, password_hash) VALUES (?, ?, ?)',
      [username, email, passwordHash]
    );

    // Clean up OTP entries for this email
    await pool.query('DELETE FROM otp_verifications WHERE email = ?', [email]);

    // Establish session
    req.session.userId = result.insertId;
    req.session.username = username;
    req.session.email = email;

    res.status(201).json({
      success: true,
      user: { id: result.insertId, username, email }
    });

  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Registration failed due to a database error.' });
  }
});

// Route: Login
app.post('/api/auth/login', async (req, res) => {
  const { email, password } = req.body;
  if (!email || !password) {
    return res.status(400).json({ error: 'Email and password are required.' });
  }

  try {
    const [rows] = await pool.query('SELECT * FROM users WHERE email = ?', [email]);
    if (rows.length === 0) {
      return res.status(401).json({ error: 'Invalid email or password.' });
    }

    const user = rows[0];
    const match = await bcrypt.compare(password, user.password_hash);
    if (!match) {
      return res.status(401).json({ error: 'Invalid email or password.' });
    }

    req.session.userId = user.id;
    req.session.username = user.username;
    req.session.email = user.email;

    res.json({
      success: true,
      user: { id: user.id, username: user.username, email: user.email }
    });

  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Server authentication failed.' });
  }
});

// Route: Logout
app.post('/api/auth/logout', (req, res) => {
  req.session.destroy((err) => {
    if (err) {
      return res.status(500).json({ error: 'Failed to log out.' });
    }
    res.clearCookie('connect.sid');
    res.json({ success: true, message: 'Logged out successfully.' });
  });
});

// ==========================================
// PROFILE MANAGEMENT API
// ==========================================

// Route: Update username
app.post('/api/profile/update-username', isAuthenticated, async (req, res) => {
  const { username } = req.body;
  if (!username || username.trim() === '') {
    return res.status(400).json({ error: 'Username cannot be blank.' });
  }

  try {
    await pool.query('UPDATE users SET username = ? WHERE id = ?', [username, req.session.userId]);
    req.session.username = username;
    res.json({ success: true, message: 'Username updated successfully.' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to update username.' });
  }
});

// Route: Update email (verifies OTP sent to the NEW email address)
app.post('/api/profile/update-email', isAuthenticated, async (req, res) => {
  const { email, otp } = req.body;
  if (!email || !otp) {
    return res.status(400).json({ error: 'New email address and OTP are required.' });
  }

  try {
    // Check if new email is already occupied
    const [existing] = await pool.query('SELECT id FROM users WHERE email = ? AND id != ?', [email, req.session.userId]);
    if (existing.length > 0) {
      return res.status(400).json({ error: 'Email is already taken by another user.' });
    }

    // Verify OTP
    const [otpRows] = await pool.query(
      'SELECT id FROM otp_verifications WHERE email = ? AND code = ? AND type = "email_update" AND expires_at > NOW() ORDER BY created_at DESC LIMIT 1',
      [email, otp]
    );

    if (otpRows.length === 0) {
      return res.status(400).json({ error: 'Invalid or expired verification code.' });
    }

    // Update Email
    await pool.query('UPDATE users SET email = ? WHERE id = ?', [email, req.session.userId]);
    req.session.email = email;

    // Clean up OTPs
    await pool.query('DELETE FROM otp_verifications WHERE email = ?', [email]);

    res.json({ success: true, message: 'Email address updated successfully.', email });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to update email address.' });
  }
});

// Route: Update password (verifies OTP sent to CURRENT email)
app.post('/api/profile/update-password', isAuthenticated, async (req, res) => {
  const { password, otp } = req.body;
  if (!password || !otp) {
    return res.status(400).json({ error: 'New password and OTP are required.' });
  }

  try {
    // Verify OTP on the user's current email
    const [otpRows] = await pool.query(
      'SELECT id FROM otp_verifications WHERE email = ? AND code = ? AND type = "password_update" AND expires_at > NOW() ORDER BY created_at DESC LIMIT 1',
      [req.session.email, otp]
    );

    if (otpRows.length === 0) {
      return res.status(400).json({ error: 'Invalid or expired verification code.' });
    }

    // Hash & update password
    const passwordHash = await bcrypt.hash(password, 10);
    await pool.query('UPDATE users SET password_hash = ? WHERE id = ?', [passwordHash, req.session.userId]);

    // Clean up OTPs
    await pool.query('DELETE FROM otp_verifications WHERE email = ?', [req.session.email]);

    res.json({ success: true, message: 'Password updated successfully.' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to update password.' });
  }
});

// ==========================================
// TASKS SCHEDULER API
// ==========================================

// Route: Add a task
app.post('/api/tasks/add', isAuthenticated, async (req, res) => {
  const { title, type, scheduled_days, deadline_time, date } = req.body;
  if (!title || !type || !deadline_time) {
    return res.status(400).json({ error: 'Title, type, and deadline time are required.' });
  }

  try {
    const today = getLocalDateString(new Date());

    if (type === 'one-time') {
      if (!date) {
        return res.status(400).json({ error: 'Date is required for one-time tasks.' });
      }
      if (date < today) {
        return res.status(400).json({ error: 'Cannot schedule tasks for past dates.' });
      }
    }

    let daysStr = null;
    if (type === 'recurring') {
      if (!scheduled_days || !Array.isArray(scheduled_days) || scheduled_days.length === 0) {
        return res.status(400).json({ error: 'At least one recurring day must be selected.' });
      }
      daysStr = JSON.stringify(scheduled_days); // Save as JSON string
    }

    const taskDate = type === 'one-time' ? date : null;

    await pool.query(
      'INSERT INTO tasks (user_id, title, type, scheduled_days, deadline_time, date) VALUES (?, ?, ?, ?, ?, ?)',
      [req.session.userId, title, type, daysStr, deadline_time, taskDate]
    );

    res.status(201).json({ success: true, message: 'Task added successfully.' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to create task.' });
  }
});

// Route: Get tasks for a specific date
app.get('/api/tasks', isAuthenticated, async (req, res) => {
  const targetDate = req.query.date || getLocalDateString(new Date());

  try {
    // Parse target date to find weekday (e.g. "Sun", "Mon", etc.)
    const parsedDate = new Date(targetDate);
    const weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const weekday = weekdays[parsedDate.getDay()];

    const query = `
      SELECT t.*, tc.status AS completion_status, tc.completed_at
      FROM tasks t
      LEFT JOIN task_completions tc ON t.id = tc.task_id AND tc.date = ?
      WHERE t.user_id = ?
        AND (
          (t.type = 'one-time' AND t.date = ?)
          OR (t.type = 'daily')
          OR (t.type = 'recurring' AND JSON_CONTAINS(t.scheduled_days, JSON_QUOTE(?)))
        )
      ORDER BY t.deadline_time ASC
    `;

    const [tasks] = await pool.query(query, [targetDate, req.session.userId, targetDate, weekday]);

    // Apply auto-fail logic on queried tasks
    const processedTasks = tasks.map(task => {
      const today = getLocalDateString(new Date());
      const nowTime = getLocalTimeString(new Date());
      let status = 'pending';
      let canTick = true;

      if (task.completion_status === 'completed') {
        status = 'completed';
      } else if (task.completion_status === 'failed') {
        status = 'failed';
        canTick = false;
      } else {
        // Not completed. Check if deadline has passed.
        // Deadline passed if:
        // 1. targetDate is in the absolute past
        // 2. targetDate is today and current system time is past the deadline
        const deadlinePassed = (targetDate < today) || (targetDate === today && nowTime >= task.deadline_time);

        if (deadlinePassed) {
          status = 'failed';
          canTick = false;
        }
      }

      return {
        id: task.id,
        title: task.title,
        type: task.type,
        scheduled_days: task.scheduled_days ? JSON.parse(task.scheduled_days) : null,
        deadline_time: task.deadline_time,
        date: task.date,
        status: status,
        can_tick: canTick
      };
    });

    res.json({ date: targetDate, tasks: processedTasks });

  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to retrieve tasks.' });
  }
});

// Route: Toggle task completion / check status (Tick/Checkbox)
app.post('/api/tasks/tick', isAuthenticated, async (req, res) => {
  const { taskId, date, status } = req.body; // status: 'completed' or 'failed'
  if (!taskId || !date || !status) {
    return res.status(400).json({ error: 'TaskId, date, and status are required.' });
  }

  try {
    // Check if task exists and belongs to the user
    const [rows] = await pool.query('SELECT * FROM tasks WHERE id = ? AND user_id = ?', [taskId, req.session.userId]);
    if (rows.length === 0) {
      return res.status(404).json({ error: 'Task not found.' });
    }
    const task = rows[0];

    // Enforce lock if deadline has passed
    const today = getLocalDateString(new Date());
    const nowTime = getLocalTimeString(new Date());
    const deadlinePassed = (date < today) || (date === today && nowTime >= task.deadline_time);

    if (deadlinePassed) {
      return res.status(400).json({ error: 'Deadline has passed. Uncompleted tasks cannot be completed.' });
    }

    if (status === 'completed') {
      // Insert or update as completed
      await pool.query(
        `INSERT INTO task_completions (task_id, date, status) VALUES (?, ?, 'completed')
         ON DUPLICATE KEY UPDATE status = 'completed'`,
        [taskId, date]
      );
    } else {
      // Uncheck task: delete completion record to return it to pending status
      await pool.query('DELETE FROM task_completions WHERE task_id = ? AND date = ?', [taskId, date]);
    }

    res.json({ success: true, message: 'Task status updated.' });

  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database update failed.' });
  }
});

// Helper: Calculate progress percentage for a specific day
async function getDailyProgressPercentage(userId, dateStr) {
  const parsedDate = new Date(dateStr);
  const weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const weekday = weekdays[parsedDate.getDay()];

  // Fetch tasks active on that date
  const [tasks] = await pool.query(
    `SELECT t.id, t.deadline_time, tc.status AS completion_status
     FROM tasks t
     LEFT JOIN task_completions tc ON t.id = tc.task_id AND tc.date = ?
     WHERE t.user_id = ?
       AND (
         (t.type = 'one-time' AND t.date = ?)
         OR (t.type = 'daily')
         OR (t.type = 'recurring' AND JSON_CONTAINS(t.scheduled_days, JSON_QUOTE(?)))
       )`,
    [dateStr, userId, dateStr, weekday]
  );

  if (tasks.length === 0) return null; // No tasks, skip this day in average computations

  let completedCount = 0;
  tasks.forEach(task => {
    if (task.completion_status === 'completed') {
      completedCount++;
    }
  });

  return (completedCount / tasks.length) * 100;
}

// Route: Calculate analytics (Today's progress, weekly average, monthly average, and custom date duration range progress)
app.get('/api/tasks/stats', isAuthenticated, async (req, res) => {
  const { startDate, endDate } = req.query;

  try {
    const today = getLocalDateString(new Date());

    // 1. Today's progress
    const todayProg = await getDailyProgressPercentage(req.session.userId, today);

    // 2. Weekly average (last 7 calendar days including today)
    let weeklySum = 0;
    let weeklyDaysWithTasks = 0;
    for (let i = 0; i < 7; i++) {
      const d = new Date();
      d.setDate(d.getDate() - i);
      const dStr = getLocalDateString(d);
      const prog = await getDailyProgressPercentage(req.session.userId, dStr);
      if (prog !== null) {
        weeklySum += prog;
        weeklyDaysWithTasks++;
      }
    }
    const weeklyAvg = weeklyDaysWithTasks > 0 ? (weeklySum / weeklyDaysWithTasks) : 0;

    // 3. Monthly average (last 30 calendar days including today)
    let monthlySum = 0;
    let monthlyDaysWithTasks = 0;
    for (let i = 0; i < 30; i++) {
      const d = new Date();
      d.setDate(d.getDate() - i);
      const dStr = getLocalDateString(d);
      const prog = await getDailyProgressPercentage(req.session.userId, dStr);
      if (prog !== null) {
        monthlySum += prog;
        monthlyDaysWithTasks++;
      }
    }
    const monthlyAvg = monthlyDaysWithTasks > 0 ? (monthlySum / monthlyDaysWithTasks) : 0;

    // 4. Custom range progress
    let rangeAvg = null;
    if (startDate && endDate) {
      let rangeSum = 0;
      let rangeDaysWithTasks = 0;
      const start = new Date(startDate);
      const end = new Date(endDate);

      // Iterate dates from start to end
      for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
        const dStr = getLocalDateString(d);
        const prog = await getDailyProgressPercentage(req.session.userId, dStr);
        if (prog !== null) {
          rangeSum += prog;
          rangeDaysWithTasks++;
        }
      }
      rangeAvg = rangeDaysWithTasks > 0 ? (rangeSum / rangeDaysWithTasks) : 0;
    }

    res.json({
      todayProgress: todayProg !== null ? Math.round(todayProg) : 0,
      weeklyAverage: Math.round(weeklyAvg),
      monthlyAverage: Math.round(monthlyAvg),
      rangeAverage: rangeAvg !== null ? Math.round(rangeAvg) : null
    });

  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to compile scheduler statistics.' });
  }
});

// Route: Monthly progress matrix details
app.get('/api/tasks/monthly-grid', isAuthenticated, async (req, res) => {
  const { year, month } = req.query; // e.g. year=2026, month=6 (1-indexed)
  if (!year || !month) {
    return res.status(400).json({ error: 'Year and month parameters are required.' });
  }

  try {
    const y = parseInt(year);
    const m = parseInt(month) - 1; // 0-indexed in JS Date
    const daysInMonth = new Date(y, m + 1, 0).getDate();

    // Fetch all user's tasks
    const [tasks] = await pool.query(
      'SELECT id, title, type, scheduled_days, deadline_time, date FROM tasks WHERE user_id = ?',
      [req.session.userId]
    );

    // Fetch completions of the user's tasks in this month
    const firstDate = `${y}-${String(m + 1).padStart(2, '0')}-01`;
    const lastDate = `${y}-${String(m + 1).padStart(2, '0')}-${String(daysInMonth).padStart(2, '0')}`;

    const [completions] = await pool.query(
      `SELECT tc.task_id, tc.date, tc.status
       FROM task_completions tc
       JOIN tasks t ON tc.task_id = t.id
       WHERE t.user_id = ? AND tc.date BETWEEN ? AND ?`,
      [req.session.userId, firstDate, lastDate]
    );

    // Group completions by taskId -> dateString
    const completionMap = {};
    completions.forEach(c => {
      const dStr = getLocalDateString(new Date(c.date));
      if (!completionMap[c.task_id]) {
        completionMap[c.task_id] = {};
      }
      completionMap[c.task_id][dStr] = c.status;
    });

    const matrix = [];
    const weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const today = getLocalDateString(new Date());
    const nowTime = getLocalTimeString(new Date());

    // Iterate each task to build its grid status per day
    tasks.forEach(task => {
      let activeDaysCount = 0;
      let completedDaysCount = 0;
      const dayStatuses = [];

      for (let day = 1; day <= daysInMonth; day++) {
        const currentDate = new Date(y, m, day);
        const dateStr = getLocalDateString(currentDate);
        const dayOfWeek = weekdays[currentDate.getDay()];

        // Determine if task was active on this day
        let isActive = false;
        if (task.type === 'one-time' && task.date === dateStr) {
          isActive = true;
        } else if (task.type === 'daily') {
          isActive = true;
        } else if (task.type === 'recurring') {
          const schedDays = JSON.parse(task.scheduled_days || '[]');
          if (schedDays.includes(dayOfWeek)) {
            isActive = true;
          }
        }

        let status = 'none'; // 'none', 'pending', 'completed', 'failed'
        if (isActive) {
          activeDaysCount++;
          const recordedStatus = completionMap[task.id]?.[dateStr];

          if (recordedStatus === 'completed') {
            status = 'completed';
            completedDaysCount++;
          } else if (recordedStatus === 'failed') {
            status = 'failed';
          } else {
            // Check deadline
            const passed = (dateStr < today) || (dateStr === today && nowTime >= task.deadline_time);
            status = passed ? 'failed' : 'pending';
          }
        }

        dayStatuses.push({ day, date: dateStr, status });
      }

      const avgProgress = activeDaysCount > 0 ? Math.round((completedDaysCount / activeDaysCount) * 100) : 0;

      matrix.push({
        id: task.id,
        title: task.title,
        type: task.type,
        deadline: task.deadline_time,
        avgProgress: avgProgress,
        statuses: dayStatuses
      });
    });

    // Calculate daily average progress for the entire month (for bottom columns)
    const dailyAverages = [];
    for (let day = 1; day <= daysInMonth; day++) {
      let activeTasksCount = 0;
      let completedTasksCount = 0;

      matrix.forEach(row => {
        const statusObj = row.statuses.find(s => s.day === day);
        if (statusObj && statusObj.status !== 'none') {
          activeTasksCount++;
          if (statusObj.status === 'completed') {
            completedTasksCount++;
          }
        }
      });

      const dayAvg = activeTasksCount > 0 ? Math.round((completedTasksCount / activeTasksCount) * 100) : null;
      dailyAverages.push({ day, average: dayAvg });
    }

    res.json({
      year,
      month,
      daysCount: daysInMonth,
      matrix: matrix,
      dailyAverages: dailyAverages
    });

  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to retrieve monthly matrix.' });
  }
});

// ==========================================
// MEDIA DIARY API
// ==========================================

// Route: Save/Update diary for a date
app.post('/api/diary', isAuthenticated, upload.single('mediaFile'), async (req, res) => {
  const { date, content } = req.body;
  if (!date) {
    return res.status(400).json({ error: 'Date is required.' });
  }

  let mediaPath = null;
  let mediaType = null;
  let mediaName = null;

  if (req.file) {
    mediaPath = `/uploads/${req.file.filename}`;
    mediaName = req.file.originalname;
    const ext = path.extname(req.file.originalname).toLowerCase();
    if (['.jpg', '.jpeg', '.png', '.gif', '.webp', '.svg'].includes(ext)) {
      mediaType = 'image';
    } else if (['.mp4', '.mov', '.avi', '.mkv', '.webm'].includes(ext)) {
      mediaType = 'video';
    }
  }

  try {
    // Check if diary already exists
    const [existing] = await pool.query('SELECT * FROM diaries WHERE user_id = ? AND date = ?', [req.session.userId, date]);

    if (existing.length > 0) {
      // Update diary entry
      let updateQuery = 'UPDATE diaries SET content = ?';
      const params = [content];

      if (req.file) {
        updateQuery += ', media_path = ?, media_type = ?, media_name = ?';
        params.push(mediaPath, mediaType, mediaName);

        // Delete old file if present
        const oldPath = existing[0].media_path;
        if (oldPath) {
          const oldFullFilePath = path.join(__dirname, 'public', oldPath);
          if (fs.existsSync(oldFullFilePath)) {
            fs.unlinkSync(oldFullFilePath);
          }
        }
      }

      updateQuery += ' WHERE user_id = ? AND date = ?';
      params.push(req.session.userId, date);

      await pool.query(updateQuery, params);
    } else {
      // Insert new diary entry
      await pool.query(
        'INSERT INTO diaries (user_id, date, content, media_path, media_type, media_name) VALUES (?, ?, ?, ?, ?, ?)',
        [req.session.userId, date, content || '', mediaPath, mediaType, mediaName]
      );
    }

    res.json({ success: true, message: 'Diary entry saved successfully.' });

  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to save diary entry.' });
  }
});

// Route: Get diary entry for a date
app.get('/api/diary', isAuthenticated, async (req, res) => {
  const { date } = req.query;
  if (!date) {
    return res.status(400).json({ error: 'Date is required.' });
  }

  try {
    const [rows] = await pool.query('SELECT * FROM diaries WHERE user_id = ? AND date = ?', [req.session.userId, date]);

    if (rows.length === 0) {
      return res.json({ date, content: '', media_path: null, media_type: null, media_name: null });
    }

    res.json(rows[0]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to retrieve diary entry.' });
  }
});

// Start Server
app.listen(PORT, () => {
  console.log(`Scheduler Express server is running on http://localhost:${PORT}`);
});
