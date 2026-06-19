// AeroSched App Frontend Engine

let currentUser = null;
let currentDate = ''; // YYYY-MM-DD format
let tasks = [];
let alarmState = {
  warnedTasks: new Set(),    // taskIds that triggered the 10m30s warning
  deadlineTasks: new Set(),  // taskIds that triggered the deadline alarm
  activeAlarmTask: null,
  isSounding: false
};

// Year/Month trackers for Matrix
let matrixYearVal = new Date().getFullYear();
let matrixMonthVal = new Date().getMonth() + 1;

// Setup app state on start
window.addEventListener('DOMContentLoaded', () => {
  initApp();
});

async function initApp() {
  // Set default current date to local today
  currentDate = getLocalDateString(new Date());
  document.getElementById('scheduler-date').value = currentDate;
  document.getElementById('diary-date').value = currentDate;
  
  // Set default search ranges
  const weekAgo = new Date();
  weekAgo.setDate(weekAgo.getDate() - 7);
  document.getElementById('stats-start-date').value = getLocalDateString(weekAgo);
  document.getElementById('stats-end-date').value = currentDate;

  // Initialize Matrix Year Filter options (current year +- 2)
  const yrSelect = document.getElementById('matrix-year');
  for (let y = matrixYearVal - 2; y <= matrixYearVal + 2; y++) {
    const opt = document.createElement('option');
    opt.value = y;
    opt.textContent = y;
    if (y === matrixYearVal) opt.selected = true;
    yrSelect.appendChild(opt);
  }
  document.getElementById('matrix-month').value = matrixMonthVal;

  // Check user session
  await checkSession();

  // Run real-time background alarm poll every 1 second
  setInterval(checkAlarms, 1000);
}

// Time Helpers
function getLocalDateString(date) {
  const offset = date.getTimezoneOffset();
  const localDate = new Date(date.getTime() - (offset * 60 * 1000));
  return localDate.toISOString().split('T')[0];
}

function getLocalTimeString(date) {
  return date.toTimeString().split(' ')[0]; // "HH:MM:SS"
}

// Switch UI main panels
function switchView(viewId) {
  if (!currentUser && viewId !== 'auth-panel') {
    switchView('auth-panel');
    return;
  }

  // Deactivate all nav buttons and panels
  document.querySelectorAll('.nav-btn').forEach(btn => btn.classList.remove('active'));
  document.querySelectorAll('.view-panel').forEach(panel => panel.classList.add('hidden'));

  // Activate targets
  document.getElementById(viewId).classList.remove('hidden');
  
  // Set navbar button active
  const btnMap = {
    'scheduler-view': 0,
    'matrix-view': 1,
    'diary-view': 2,
    'profile-view': 3
  };
  const index = btnMap[viewId];
  if (index !== undefined) {
    const btns = document.querySelectorAll('.nav-links .nav-btn');
    if (btns[index]) btns[index].classList.add('active');
  }

  // Reload statistics/details if switching into panels
  if (viewId === 'scheduler-view') {
    loadDailyTasks();
  } else if (viewId === 'matrix-view') {
    loadMonthlyMatrix();
  } else if (viewId === 'diary-view') {
    loadDailyDiary();
  } else if (viewId === 'profile-view') {
    loadProfileDetails();
  }
}

// Switch Authentication forms
function switchAuthTab(tab) {
  document.querySelectorAll('.auth-tab').forEach(b => b.classList.remove('active'));
  document.getElementById('login-form').classList.add('hidden');
  document.getElementById('register-form').classList.add('hidden');

  if (tab === 'login') {
    document.getElementById('tab-login-btn').classList.add('active');
    document.getElementById('login-form').classList.remove('hidden');
  } else {
    document.getElementById('tab-register-btn').classList.add('active');
    document.getElementById('register-form').classList.remove('hidden');
  }
}

// Toast Alert display helper
function showToast(message, type = 'info') {
  const container = document.getElementById('toast-container');
  const toast = document.createElement('div');
  toast.className = `toast ${type}`;
  
  let icon = 'info';
  if (type === 'success') icon = 'check-circle';
  if (type === 'error') icon = 'alert-triangle';

  toast.innerHTML = `<i class="lucide-${icon}"></i> <span>${message}</span>`;
  container.appendChild(toast);

  // Animate slide-out
  setTimeout(() => {
    toast.classList.add('fade-out');
    toast.addEventListener('animationend', () => {
      toast.remove();
    });
  }, 4000);
}

// Web Audio API Beep Alarm Builder
let audioCtx = null;
let alarmIntervalId = null;

function playAlarmSound() {
  if (!audioCtx) {
    audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  }
  if (alarmIntervalId) return; // Already beeping

  alarmState.isSounding = true;
  alarmIntervalId = setInterval(() => {
    if (audioCtx.state === 'suspended') {
      audioCtx.resume();
    }
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(950, audioCtx.currentTime);
    
    gain.gain.setValueAtTime(0.25, audioCtx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.01, audioCtx.currentTime + 0.35);
    
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    
    osc.start();
    osc.stop(audioCtx.currentTime + 0.4);
  }, 500); // Sound every 500ms
}

function stopAlarmSound() {
  if (alarmIntervalId) {
    clearInterval(alarmIntervalId);
    alarmIntervalId = null;
    alarmState.isSounding = false;
  }
}

// ==========================================
// SESSION & AUTH API CALLS
// ==========================================

async function checkSession() {
  try {
    const res = await fetch('/api/auth/session');
    const data = await res.json();
    if (data.user) {
      currentUser = data.user;
      document.getElementById('app-header').classList.remove('hidden');
      document.getElementById('auth-panel').classList.add('hidden');
      
      // Update displays
      document.getElementById('header-username').textContent = currentUser.username;
      document.getElementById('header-avatar').textContent = currentUser.username.charAt(0).toUpperCase();
      
      switchView('scheduler-view');
    } else {
      currentUser = null;
      document.getElementById('app-header').classList.add('hidden');
      document.getElementById('auth-panel').classList.remove('hidden');
      switchView('auth-panel');
    }
  } catch (err) {
    console.error(err);
  }
}

async function handleLogin(e) {
  e.preventDefault();
  const email = document.getElementById('login-email').value;
  const password = document.getElementById('login-password').value;

  try {
    const res = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password })
    });
    const data = await res.json();
    if (res.ok) {
      showToast('Logged in successfully!', 'success');
      await checkSession();
    } else {
      showToast(data.error || 'Authentication failed.', 'error');
    }
  } catch (err) {
    showToast('Failed to connect to backend server.', 'error');
  }
}

async function sendRegisterOTP() {
  const email = document.getElementById('register-email').value;
  const statusEl = document.getElementById('register-otp-msg');
  if (!email) {
    showToast('Please type your email address first.', 'error');
    return;
  }

  statusEl.textContent = 'Sending code...';
  statusEl.className = 'otp-status-msg';

  try {
    const res = await fetch('/api/auth/send-otp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, type: 'register' })
    });
    const data = await res.json();
    if (res.ok) {
      statusEl.textContent = data.message;
      statusEl.className = 'otp-status-msg success';
      if (data.debugOtp) {
        showToast(`DEBUG Mode: OTP code is ${data.debugOtp}`, 'info');
      } else {
        showToast('OTP sent successfully to email.', 'success');
      }
    } else {
      statusEl.textContent = data.error;
      statusEl.className = 'otp-status-msg error';
      showToast(data.error, 'error');
    }
  } catch (err) {
    statusEl.textContent = 'Failed to request code.';
    statusEl.className = 'otp-status-msg error';
  }
}

async function handleRegister(e) {
  e.preventDefault();
  const username = document.getElementById('register-username').value;
  const email = document.getElementById('register-email').value;
  const password = document.getElementById('register-password').value;
  const otp = document.getElementById('register-otp').value;

  try {
    const res = await fetch('/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, email, password, otp })
    });
    const data = await res.json();
    if (res.ok) {
      showToast('Registration complete!', 'success');
      // Reset form
      document.getElementById('register-form').reset();
      document.getElementById('register-otp-msg').textContent = '';
      await checkSession();
    } else {
      showToast(data.error || 'Registration failed.', 'error');
    }
  } catch (err) {
    showToast('Network error during registration.', 'error');
  }
}

async function handleLogout() {
  try {
    const res = await fetch('/api/auth/logout', { method: 'POST' });
    if (res.ok) {
      showToast('Logged out successfully.', 'info');
      currentUser = null;
      // Clear local states
      alarmState.warnedTasks.clear();
      alarmState.deadlineTasks.clear();
      stopAlarmSound();
      await checkSession();
    }
  } catch (err) {
    showToast('Failed to logout cleanly.', 'error');
  }
}

// ==========================================
// TASKS SCHEDULER LOGIC
// ==========================================

// Adjust date filter (Timeline view)
function adjustDate(days) {
  const d = new Date(currentDate);
  d.setDate(d.getDate() + days);
  currentDate = getLocalDateString(d);
  document.getElementById('scheduler-date').value = currentDate;
  loadDailyTasks();
}

async function loadDailyTasks() {
  currentDate = document.getElementById('scheduler-date').value;
  try {
    const res = await fetch(`/api/tasks?date=${currentDate}`);
    const data = await res.json();
    if (res.ok) {
      tasks = data.tasks;
      renderTasks();
      loadStats();
    }
  } catch (err) {
    console.error('Failed to load daily tasks.', err);
  }
}

function toggleAddTaskType() {
  const type = document.getElementById('task-type').value;
  const fields = document.getElementById('recurring-days-field');
  if (type === 'recurring') {
    fields.classList.remove('hidden');
  } else {
    fields.classList.add('hidden');
  }
}

async function handleAddTask(e) {
  e.preventDefault();
  const title = document.getElementById('task-title').value;
  const type = document.getElementById('task-type').value;
  const deadline_time = document.getElementById('task-deadline').value + ':00'; // Append seconds for MySQL
  const date = currentDate;

  const scheduled_days = [];
  if (type === 'recurring') {
    document.querySelectorAll('#recurring-days-field input:checked').forEach(cb => {
      scheduled_days.push(cb.value);
    });
    if (scheduled_days.length === 0) {
      showToast('Please select at least one weekday.', 'error');
      return;
    }
  }

  try {
    const res = await fetch('/api/tasks/add', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title, type, scheduled_days, deadline_time, date })
    });
    const data = await res.json();
    if (res.ok) {
      showToast('Task added successfully.', 'success');
      document.getElementById('add-task-form').reset();
      document.getElementById('recurring-days-field').classList.add('hidden');
      loadDailyTasks();
    } else {
      showToast(data.error, 'error');
    }
  } catch (err) {
    showToast('Failed to save task.', 'error');
  }
}

function renderTasks() {
  const listEl = document.getElementById('task-list');
  listEl.innerHTML = '';

  if (tasks.length === 0) {
    listEl.innerHTML = `
      <div class="empty-state">
        <i class="lucide-sparkles"></i>
        <h3>No activities scheduled for today</h3>
        <p>Use the panel on the right to schedule code sessions, daily habits, or deadline tasks.</p>
      </div>
    `;
    return;
  }

  tasks.forEach(task => {
    const isCompleted = task.status === 'completed';
    const isFailed = task.status === 'failed';
    const isLocked = !task.can_tick;

    const taskItem = document.createElement('div');
    taskItem.className = `task-item ${isCompleted ? 'completed' : ''} ${isFailed ? 'failed' : ''}`;

    let badgeClass = `badge badge-${task.type}`;
    let displayType = task.type.replace('-', ' ');

    // Display formatted time
    const tParts = task.deadline_time.split(':');
    const displayTime = `${tParts[0]}:${tParts[1]}`;

    taskItem.innerHTML = `
      <div class="task-left">
        <label class="tick-container ${isLocked ? 'disabled' : ''}">
          <input type="checkbox" ${isCompleted ? 'checked' : ''} ${isLocked ? 'disabled' : ''} onchange="toggleTaskTick(this, ${task.id})">
          <span class="checkmark"></span>
        </label>
        <div class="task-info">
          <span class="task-title">${task.title}</span>
          <div class="task-meta">
            <span class="${badgeClass}">${displayType}</span>
            <span><i class="lucide-clock" style="font-size: 0.8rem; vertical-align: middle;"></i> ${displayTime}</span>
            ${isFailed ? '<span class="task-status-text status-failed">Failed</span>' : ''}
            ${isCompleted ? '<span class="task-status-text status-completed">Finished</span>' : ''}
          </div>
        </div>
      </div>
    `;
    listEl.appendChild(taskItem);
  });
}

async function toggleTaskTick(checkbox, taskId) {
  const status = checkbox.checked ? 'completed' : 'pending';
  
  try {
    const res = await fetch('/api/tasks/tick', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ taskId, date: currentDate, status })
    });
    const data = await res.json();
    if (res.ok) {
      showToast(checkbox.checked ? 'Task finished!' : 'Task set to pending.', 'success');
      loadDailyTasks();
    } else {
      checkbox.checked = !checkbox.checked; // Revert checkbox visual
      showToast(data.error || 'Failed to update task status.', 'error');
    }
  } catch (err) {
    checkbox.checked = !checkbox.checked;
    showToast('Failed to update task.', 'error');
  }
}

// ==========================================
// STATISTICS & FILTERS
// ==========================================

async function loadStats() {
  try {
    const res = await fetch('/api/tasks/stats');
    const data = await res.json();
    if (res.ok) {
      document.getElementById('stat-today-val').textContent = `${data.todayProgress}%`;
      document.getElementById('stat-today-bar').style.width = `${data.todayProgress}%`;

      document.getElementById('stat-week-val').textContent = `${data.weeklyAverage}%`;
      document.getElementById('stat-week-bar').style.width = `${data.weeklyAverage}%`;

      document.getElementById('stat-month-val').textContent = `${data.monthlyAverage}%`;
      document.getElementById('stat-month-bar').style.width = `${data.monthlyAverage}%`;
    }
  } catch (err) {
    console.error('Failed to load stats.', err);
  }
}

async function loadCustomStats() {
  const start = document.getElementById('stats-start-date').value;
  const end = document.getElementById('stats-end-date').value;
  if (!start || !end) {
    showToast('Please select start and end dates.', 'error');
    return;
  }
  if (start > end) {
    showToast('Start date must be before or equal to End date.', 'error');
    return;
  }

  try {
    const res = await fetch(`/api/tasks/stats?startDate=${start}&endDate=${end}`);
    const data = await res.json();
    if (res.ok) {
      document.getElementById('stat-range-container').classList.remove('hidden');
      document.getElementById('stat-range-val').textContent = `${data.rangeAverage}%`;
      document.getElementById('stat-range-bar').style.width = `${data.rangeAverage}%`;
      showToast('Date range statistics calculated.', 'success');
    }
  } catch (err) {
    showToast('Failed to compile range statistics.', 'error');
  }
}

// ==========================================
// MONTHLY MATRIX VIEW
// ==========================================

async function loadMonthlyMatrix() {
  const matrixYear = document.getElementById('matrix-year').value;
  const matrixMonth = document.getElementById('matrix-month').value;

  try {
    const res = await fetch(`/api/tasks/monthly-grid?year=${matrixYear}&month=${matrixMonth}`);
    const data = await res.json();
    if (res.ok) {
      buildMatrixTable(data);
    }
  } catch (err) {
    console.error('Matrix load failed.', err);
  }
}

function buildMatrixTable(data) {
  const table = document.getElementById('matrix-table');
  table.innerHTML = '';

  const daysCount = data.daysCount;
  const matrix = data.matrix;
  const dailyAverages = data.dailyAverages;

  // 1. Build Header Row (Dates)
  const headerRow = document.createElement('tr');
  
  const actHeader = document.createElement('th');
  actHeader.className = 'activity-col';
  actHeader.textContent = 'Activities';
  headerRow.appendChild(actHeader);

  const avgHeader = document.createElement('th');
  avgHeader.className = 'avg-col';
  avgHeader.textContent = 'Avg %';
  headerRow.appendChild(avgHeader);

  for (let d = 1; d <= daysCount; d++) {
    const dayTh = document.createElement('th');
    dayTh.textContent = d;
    headerRow.appendChild(dayTh);
  }
  table.appendChild(headerRow);

  // 2. Build rows for each task
  if (matrix.length === 0) {
    const emptyRow = document.createElement('tr');
    const cell = document.createElement('td');
    cell.colSpan = daysCount + 2;
    cell.innerHTML = '<span style="color: var(--text-secondary);">No tasks configured. Go to Scheduler to create.</span>';
    emptyRow.appendChild(cell);
    table.appendChild(emptyRow);
    return;
  }

  matrix.forEach(row => {
    const tr = document.createElement('tr');
    
    // Activity Name
    const titleTd = document.createElement('td');
    titleTd.className = 'activity-col';
    titleTd.innerHTML = `<div>${row.title}</div><small style="color: var(--text-secondary); font-weight: normal;">${row.type} (${row.deadline.slice(0,5)})</small>`;
    tr.appendChild(titleTd);

    // Row average progress
    const avgTd = document.createElement('td');
    avgTd.className = 'avg-col';
    avgTd.textContent = `${row.avgProgress}%`;
    tr.appendChild(avgTd);

    // Days columns
    row.statuses.forEach(statusObj => {
      const dayTd = document.createElement('td');
      dayTd.className = `matrix-cell-tick ${statusObj.status}`;
      
      let symbol = '';
      if (statusObj.status === 'completed') symbol = '✓';
      else if (statusObj.status === 'failed') symbol = '✗';
      else if (statusObj.status === 'pending') symbol = '○';
      else symbol = '·'; // Not active this day

      dayTd.textContent = symbol;

      // Make current date cell interactive (clickable) so user can toggle it right from matrix
      const todayStr = getLocalDateString(new Date());
      if (statusObj.date === todayStr && statusObj.status !== 'none' && statusObj.status !== 'failed') {
        dayTd.style.cursor = 'pointer';
        dayTd.title = 'Click to toggle task status';
        dayTd.onclick = async () => {
          const newStatus = statusObj.status === 'completed' ? 'pending' : 'completed';
          try {
            const res = await fetch('/api/tasks/tick', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ taskId: row.id, date: todayStr, status: newStatus })
            });
            if (res.ok) {
              showToast('Task toggled successfully!', 'success');
              loadMonthlyMatrix(); // Reload matrix
            }
          } catch(e){}
        };
      }

      tr.appendChild(dayTd);
    });

    table.appendChild(tr);
  });

  // 3. Build footer row (Daily averages)
  const footerRow = document.createElement('tr');
  footerRow.className = 'matrix-bottom-row';

  const labelTd = document.createElement('td');
  labelTd.className = 'activity-col';
  labelTd.textContent = 'Daily Progress Avg';
  footerRow.appendChild(labelTd);

  // Blank spacer for the row average column
  const spacerTd = document.createElement('td');
  spacerTd.textContent = '-';
  footerRow.appendChild(spacerTd);

  dailyAverages.forEach(dayAvg => {
    const avgTd = document.createElement('td');
    avgTd.textContent = dayAvg.average !== null ? `${dayAvg.average}%` : '-';
    footerRow.appendChild(avgTd);
  });

  table.appendChild(footerRow);
}

// ==========================================
// MEDIA DIARY LOGIC
// ==========================================

async function loadDailyDiary() {
  const diaryDate = document.getElementById('diary-date').value;
  const contentTextArea = document.getElementById('diary-content');
  const mediaSection = document.getElementById('diary-saved-media-section');
  const mediaList = document.getElementById('saved-media-list');

  // Reset file selector UI
  clearSelectedDiaryFile();

  try {
    const res = await fetch(`/api/diary?date=${diaryDate}`);
    const data = await res.json();
    if (res.ok) {
      contentTextArea.value = data.content || '';
      
      if (data.media_path) {
        mediaSection.classList.remove('hidden');
        mediaList.innerHTML = `
          <div class="media-item-pill" onclick="openLightbox('${data.media_path}', '${data.media_type}')">
            <span class="media-name-txt">${data.media_name}</span>
            <i class="lucide-eye" style="font-size: 0.95rem;"></i>
          </div>
        `;
      } else {
        mediaSection.classList.add('hidden');
        mediaList.innerHTML = '';
      }
    }
  } catch (err) {
    console.error('Diary loading failed.', err);
  }
}

let selectedDiaryFile = null;

function handleDiaryFileSelected() {
  const input = document.getElementById('diary-file-input');
  if (input.files && input.files[0]) {
    selectedDiaryFile = input.files[0];
    document.getElementById('selected-file-name').textContent = selectedDiaryFile.name;
    document.getElementById('selected-file-preview').classList.remove('hidden');
  }
}

function clearSelectedDiaryFile(e) {
  if (e) e.stopPropagation();
  selectedDiaryFile = null;
  document.getElementById('diary-file-input').value = '';
  document.getElementById('selected-file-preview').classList.add('hidden');
}

async function saveDiaryEntry() {
  const diaryDate = document.getElementById('diary-date').value;
  const content = document.getElementById('diary-content').value;

  const formData = new FormData();
  formData.append('date', diaryDate);
  formData.append('content', content);

  if (selectedDiaryFile) {
    formData.append('mediaFile', selectedDiaryFile);
  }

  try {
    const res = await fetch('/api/diary', {
      method: 'POST',
      body: formData
    });
    const data = await res.json();
    if (res.ok) {
      showToast('Diary entry saved successfully!', 'success');
      loadDailyDiary();
    } else {
      showToast(data.error || 'Failed to save diary.', 'error');
    }
  } catch (err) {
    showToast('Failed to upload diary details.', 'error');
  }
}

// Media Lightbox handler
function openLightbox(url, type) {
  const overlay = document.getElementById('lightbox-overlay');
  const container = overlay.querySelector('.media-preview-container');
  container.innerHTML = '';

  if (type === 'image') {
    const img = document.createElement('img');
    img.src = url;
    img.alt = 'Diary Image';
    container.appendChild(img);
  } else if (type === 'video') {
    const video = document.createElement('video');
    video.src = url;
    video.controls = true;
    video.autoplay = true;
    container.appendChild(video);
  }

  overlay.classList.add('active');
}

function closeLightbox() {
  const overlay = document.getElementById('lightbox-overlay');
  overlay.classList.remove('active');
  // Pause any playing video inside lightbox
  const video = overlay.querySelector('video');
  if (video) video.pause();
}

// ==========================================
// PROFILE MANAGEMENT LOGIC
// ==========================================

async function loadProfileDetails() {
  if (!currentUser) return;
  document.getElementById('profile-display-name').textContent = currentUser.username;
  document.getElementById('profile-display-email').textContent = currentUser.email;
  document.getElementById('profile-avatar-char').textContent = currentUser.username.charAt(0).toUpperCase();

  document.getElementById('profile-username').value = currentUser.username;
  document.getElementById('profile-email').value = '';
  document.getElementById('profile-password-current-email').value = currentUser.email;

  // Clear sub messages
  document.getElementById('profile-email-otp-msg').textContent = '';
  document.getElementById('profile-password-otp-msg').textContent = '';
}

async function handleUpdateUsername(e) {
  e.preventDefault();
  const username = document.getElementById('profile-username').value;
  try {
    const res = await fetch('/api/profile/update-username', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username })
    });
    const data = await res.json();
    if (res.ok) {
      showToast('Username updated successfully.', 'success');
      currentUser.username = username;
      document.getElementById('header-username').textContent = username;
      document.getElementById('header-avatar').textContent = username.charAt(0).toUpperCase();
      loadProfileDetails();
    } else {
      showToast(data.error, 'error');
    }
  } catch (err) {
    showToast('Failed to update name.', 'error');
  }
}

async function sendProfileEmailOTP() {
  const email = document.getElementById('profile-email').value;
  const statusEl = document.getElementById('profile-email-otp-msg');
  if (!email) {
    showToast('Please input a new email address.', 'error');
    return;
  }

  statusEl.textContent = 'Sending OTP...';
  statusEl.className = 'otp-status-msg';

  try {
    const res = await fetch('/api/auth/send-otp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, type: 'email_update' })
    });
    const data = await res.json();
    if (res.ok) {
      statusEl.textContent = data.message;
      statusEl.className = 'otp-status-msg success';
      if (data.debugOtp) {
        showToast(`DEBUG Mode: OTP code is ${data.debugOtp}`, 'info');
      } else {
        showToast('OTP sent successfully.', 'success');
      }
    } else {
      statusEl.textContent = data.error;
      statusEl.className = 'otp-status-msg error';
      showToast(data.error, 'error');
    }
  } catch (err) {
    statusEl.textContent = 'Failed to generate OTP.';
    statusEl.className = 'otp-status-msg error';
  }
}

async function handleUpdateEmail(e) {
  e.preventDefault();
  const email = document.getElementById('profile-email').value;
  const otp = document.getElementById('profile-email-otp').value;

  try {
    const res = await fetch('/api/profile/update-email', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, otp })
    });
    const data = await res.json();
    if (res.ok) {
      showToast('Email address updated.', 'success');
      currentUser.email = email;
      loadProfileDetails();
    } else {
      showToast(data.error || 'Verification failed.', 'error');
    }
  } catch (err) {
    showToast('Database connection failed.', 'error');
  }
}

async function sendProfilePasswordOTP() {
  const statusEl = document.getElementById('profile-password-otp-msg');
  statusEl.textContent = 'Sending OTP...';
  statusEl.className = 'otp-status-msg';

  try {
    const res = await fetch('/api/auth/send-otp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: currentUser.email, type: 'password_update' })
    });
    const data = await res.json();
    if (res.ok) {
      statusEl.textContent = data.message;
      statusEl.className = 'otp-status-msg success';
      if (data.debugOtp) {
        showToast(`DEBUG Mode: OTP code is ${data.debugOtp}`, 'info');
      } else {
        showToast('OTP sent to your email.', 'success');
      }
    } else {
      statusEl.textContent = data.error;
      statusEl.className = 'otp-status-msg error';
      showToast(data.error, 'error');
    }
  } catch (err) {
    statusEl.textContent = 'Failed to generate OTP.';
    statusEl.className = 'otp-status-msg error';
  }
}

async function handleUpdatePassword(e) {
  e.preventDefault();
  const otp = document.getElementById('profile-password-otp').value;
  const password = document.getElementById('profile-new-password').value;

  try {
    const res = await fetch('/api/profile/update-password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password, otp })
    });
    const data = await res.json();
    if (res.ok) {
      showToast('Password changed successfully!', 'success');
      document.getElementById('profile-password-otp').value = '';
      document.getElementById('profile-new-password').value = '';
      document.getElementById('profile-password-otp-msg').textContent = '';
    } else {
      showToast(data.error || 'Password update failed.', 'error');
    }
  } catch (err) {
    showToast('Network error during modification.', 'error');
  }
}

// ==========================================
// BACKGROUND ALARM CHECKS (RUNS EVERY SECOND)
// ==========================================

function checkAlarms() {
  if (!currentUser) return;

  const todayStr = getLocalDateString(new Date());
  
  // Only check alarms if viewing/working on today's scheduler timeline
  if (currentDate !== todayStr) return;

  const now = new Date();
  const currentSecs = now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds();

  tasks.forEach(task => {
    // Skip finished or already failed tasks
    if (task.status === 'completed' || task.status === 'failed') return;

    // Parse task deadline time "HH:MM:SS" into total seconds
    const parts = task.deadline_time.split(':');
    const deadlineSecs = parseInt(parts[0]) * 3600 + parseInt(parts[1]) * 60 + (parseInt(parts[2] || 0));

    const diff = deadlineSecs - currentSecs;

    // ALARM 1: 10 minutes and 30 seconds warning alarm
    // 10 min 30s = 630 seconds.
    // Trigger alarm warning if diff is between 625 and 630 seconds, and we haven't warned yet.
    if (diff <= 630 && diff > 620 && !alarmState.warnedTasks.has(task.id)) {
      alarmState.warnedTasks.add(task.id);
      triggerAlarmModal(task, 'Upcoming Deadline Warning', 'You have a task deadline in 10 minutes and 30 seconds! Finish it before it locks.');
    }

    // ALARM 2: Deadline Alarm (diff <= 0)
    if (diff <= 0 && !alarmState.deadlineTasks.has(task.id)) {
      alarmState.deadlineTasks.add(task.id);
      
      // Auto-refresh task to failed state locally
      task.status = 'failed';
      task.can_tick = false;
      renderTasks();
      loadStats();

      triggerAlarmModal(task, 'Task Deadline Passed!', 'You did not complete this task in time. Ticking is now disabled, and it has been marked as Failed.');
    }
  });
}

function triggerAlarmModal(task, title, message) {
  alarmState.activeAlarmTask = task;
  
  document.getElementById('alarm-headline').textContent = title;
  document.getElementById('alarm-message').textContent = message;
  document.getElementById('alarm-task-title').textContent = task.title;

  const parts = task.deadline_time.split(':');
  document.getElementById('alarm-task-time').textContent = `Deadline: ${parts[0]}:${parts[1]}`;

  // Sound the synth beep buzzer
  playAlarmSound();

  // Show overlay
  document.getElementById('alarm-overlay').classList.add('active');
}

function dismissAlarm() {
  document.getElementById('alarm-overlay').classList.remove('active');
  stopAlarmSound();
  alarmState.activeAlarmTask = null;
}

async function completeAlarmTask() {
  if (!alarmState.activeAlarmTask) return;
  const task = alarmState.activeAlarmTask;
  
  // Dismiss overlay and stop audio first
  dismissAlarm();

  // Attempt to check it as completed
  try {
    const res = await fetch('/api/tasks/tick', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ taskId: task.id, date: currentDate, status: 'completed' })
    });
    if (res.ok) {
      showToast('Task marked completed from alarm!', 'success');
      loadDailyTasks();
    } else {
      const data = await res.json();
      showToast(data.error || 'Failed to complete task.', 'error');
    }
  } catch (err) {
    showToast('Failed to send complete status.', 'error');
  }
}
