/**
 * Doctor Management System - Enhanced Version
 * Features: Admin login, chamber-specific management, schedule editing, modern UI
 */

// Week order, used for sorting days in filters and schedules
const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

// Time filter choices, in display order. Hours are minutes from midnight: [start, end)
const TIME_PERIODS = [
    { name: 'Morning', start: 0, end: 12 * 60 },          // before 12 PM
    { name: 'Afternoon', start: 12 * 60, end: 17 * 60 },  // 12 PM - 5 PM
    { name: 'Evening', start: 17 * 60, end: 24 * 60 }     // 5 PM onwards
];
const ON_APPOINTMENT = 'On appointment';
const TIME_FILTER_OPTIONS = [...TIME_PERIODS.map(period => period.name), ON_APPOINTMENT];

class DoctorManagementSystem {
    constructor() {
        this.doctorsData = [];
        this.chambersData = [];
        this.currentUser = null;
        this.currentAdminChamber = null;
        this.editingDoctorId = null;
        this.scheduleDraft = []; // the admin's chamber times shown in the schedule pop-up
        this.newDoctorDraft = []; // default availability typed into the Add New Doctor form
        this.updatingFilters = false; // Flag to prevent recursive updates
        
        // Admin passwords are checked by server.py; after login it gives a session
        // token, kept only in memory, that every save must send
        this.authToken = null;
        
        this.init();
    }

    async init() {
        try {
            await this.loadData();
            this.setupEventListeners();
            this.showLoginSection();
            // The weekly Sunday 23:55 reset runs in server.py
        } catch (error) {
            console.error('Error initializing system:', error);
            this.showError('Failed to load system data');
        }
    }

    async loadData() {
        try {
            const response = await fetch('output.json');
            const data = await response.json();
            this.doctorsData = data.doctors || [];
            this.chambersData = data.chambers || [];
            await this.populateChamberOptions();
        } catch (error) {
            console.error('Error loading data:', error);
            throw error;
        }
    }

    /**
     * Writes the current doctors and chambers back to output.json through server.py.
     * Returns true when the file was saved.
     */
    async saveData() {
        let response;
        try {
            response = await fetch('/api/save', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${this.authToken}` },
                body: JSON.stringify({ doctors: this.doctorsData, chambers: this.chambersData })
            });
        } catch (error) {
            console.error('Error saving data:', error);
            this.showError('Could not reach server.py. Is it running? Changes are only on this page.');
            return false;
        }
        if (response.ok) return true;

        const message = (await response.json().catch(() => ({}))).error || `Server replied ${response.status}`;
        if (response.status === 401) {
            // Session ended (expired or server restarted)
            this.logout(false);
            this.showError('Your login has ended. Please log in again; the last change was not saved.');
        } else if (response.status === 409) {
            // Someone else saved, or the weekly reset ran: load the current list
            await this.loadData();
            this.showAdminPanel();
            this.showError(message);
        } else {
            this.showError(`Not saved: ${message}`);
        }
        return false;
    }

    /** Fills the login list with chambers that have an admin login on the server. */
    async populateChamberOptions() {
        const chamberSelect = document.getElementById('username');
        chamberSelect.innerHTML = '<option value="">-- Select Chamber --</option>';

        let chambers = [];
        try {
            chambers = (await (await fetch('/api/admin-chambers')).json()).chambers || [];
        } catch (error) {
            console.error('Error loading admin chambers:', error);
        }
        chambers.forEach(chamber => {
            const option = document.createElement('option');
            option.value = chamber;
            option.textContent = chamber;
            chamberSelect.appendChild(option);
        });
    }

    setupEventListeners() {
        // Login system
        document.getElementById('admin-login-btn').addEventListener('click', () => this.showLoginModal());
        document.getElementById('patient-view-btn').addEventListener('click', () => this.loginAsPatient());
        document.getElementById('login-form').addEventListener('submit', (e) => this.handleAdminLogin(e));
        document.getElementById('cancel-login').addEventListener('click', () => this.hideModal('login-modal'));
        document.getElementById('register-form').addEventListener('submit', (e) => this.handleRegister(e));
        document.getElementById('cancel-register').addEventListener('click', () => this.hideModal('login-modal'));
        document.getElementById('show-register').addEventListener('click', () => this.showLoginForm('register'));
        document.getElementById('show-login').addEventListener('click', () => this.showLoginForm('login'));
        document.getElementById('logout-btn').addEventListener('click', () => this.logout());

        // Admin panel
        document.getElementById('add-doctor-btn').addEventListener('click', () => this.showAddDoctorModal());
        document.getElementById('view-all-btn').addEventListener('click', () => this.viewAllDoctors());
        document.getElementById('add-doctor-form').addEventListener('submit', (e) => this.handleAddDoctor(e));
        document.getElementById('cancel-add-doctor').addEventListener('click', () => this.hideModal('add-doctor-modal'));
        document.getElementById('add-new-doctor-time-btn').addEventListener('click', () => this.addNewDoctorTime());
        document.getElementById('edit-doctor-form').addEventListener('submit', (e) => this.handleEditDoctor(e));
        document.getElementById('cancel-edit-doctor').addEventListener('click', () => this.hideModal('edit-doctor-modal'));

        // Filters and search
        document.getElementById('search').addEventListener('click', () => this.searchDoctors());
        document.getElementById('clear-filters').addEventListener('click', () => this.clearFilters());

        // Modal close handlers
        document.querySelectorAll('.close').forEach(closeBtn => {
            closeBtn.addEventListener('click', (e) => {
                const modal = e.target.closest('.modal');
                if (modal) {
                    this.hideModal(modal.id);
                }
            });
        });

        // Schedule editor
        document.getElementById('add-schedule-btn').addEventListener('click', () => this.openInlineScheduleForm());
        document.getElementById('close-schedule').addEventListener('click', () => this.hideModal('schedule-modal'));
        // Runs before the pop-up's own click handlers (capture phase), so a new time
        // is saved even when the click that leaves it also closes the pop-up
        document.addEventListener('click', (e) => this.handleClickOutsideInlineForm(e), true);

        // Click outside modal to close
        document.querySelectorAll('.modal').forEach(modal => {
            modal.addEventListener('click', (e) => {
                if (e.target === modal) {
                    this.hideModal(modal.id);
                }
            });
        });
    }

    // Login System
    showLoginSection() {
        this.hideAllSections();
        document.getElementById('login-section').classList.remove('hidden');
    }

    showLoginModal() {
        this.showLoginForm('login');
        this.showModal('login-modal');
    }

    /** Switches the login pop-up between the login form and the register form. */
    showLoginForm(which) {
        const register = which === 'register';
        document.getElementById('login-form').classList.toggle('hidden', register);
        document.getElementById('register-form').classList.toggle('hidden', !register);
        document.getElementById('login-modal-title').textContent = register ? 'Register as Chamber Admin' : 'Admin Login';
        if (register) {
            // Every chamber can register; the invite code decides who may
            const select = document.getElementById('register-chamber');
            const chosen = select.value;
            select.innerHTML = '<option value="">-- Select Chamber --</option>' +
                this.chambersData.map(c => c.name).filter(Boolean).sort()
                    .map(name => `<option value="${this.escapeHtml(name)}">${this.escapeHtml(name)}</option>`).join('');
            select.value = chosen;
        }
    }

    async handleRegister(e) {
        e.preventDefault();
        const chamber = document.getElementById('register-chamber').value;
        const codeInput = document.getElementById('register-code');
        const passwordInput = document.getElementById('register-password');
        const againInput = document.getElementById('register-password-again');

        if (passwordInput.value.length < 8) {
            this.showError('Password must be at least 8 characters');
            return;
        }
        if (passwordInput.value !== againInput.value) {
            this.showError('The two passwords do not match');
            return;
        }

        let response, result = {};
        try {
            response = await fetch('/api/register', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ chamber, code: codeInput.value, password: passwordInput.value })
            });
            result = await response.json().catch(() => ({}));
        } catch (error) {
            console.error('Error registering:', error);
            this.showError('Could not reach the server. Please try again.');
            return;
        }
        passwordInput.value = '';
        againInput.value = '';

        if (!response.ok || !result.token) {
            this.showError(result.error || 'Registration failed');
            return;
        }
        codeInput.value = '';
        this.authToken = result.token;
        this.currentUser = 'admin';
        this.currentAdminChamber = chamber;
        await this.populateChamberOptions(); // the new login appears in the login list
        this.hideModal('login-modal');
        this.showAdminPanel();
        this.showSuccess(`Registered! You are logged in as admin for ${chamber}. Use this password from now on.`);
    }

    async handleAdminLogin(e) {
        e.preventDefault();
        const chamber = document.getElementById('username').value;
        const passwordInput = document.getElementById('password');

        let result = null;
        try {
            const response = await fetch('/api/login', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ chamber, password: passwordInput.value })
            });
            if (response.ok) result = await response.json();
        } catch (error) {
            console.error('Error logging in:', error);
            this.showError('Could not reach server.py. Is it running?');
            return;
        }
        passwordInput.value = ''; // do not leave the password in the page

        if (result && result.token) {
            this.authToken = result.token;
            this.currentUser = 'admin';
            this.currentAdminChamber = chamber;
            this.hideModal('login-modal');
            this.showAdminPanel();
            this.showSuccess(`Welcome! Logged in as admin for ${chamber}`);
        } else {
            this.showError('Invalid credentials');
        }
    }

    loginAsPatient() {
        this.currentUser = 'patient';
        this.currentAdminChamber = null;
        this.showPatientView();
    }

    logout(showMessage = true) {
        if (this.authToken) {
            // Tell the server to end the session; the page logs out either way
            fetch('/api/logout', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${this.authToken}` },
                body: '{}'
            }).catch(() => {});
        }
        this.authToken = null;
        this.currentUser = null;
        this.currentAdminChamber = null;
        this.showLoginSection();
        if (showMessage) this.showInfo('Logged out successfully');
    }

    // Admin Panel
    showAdminPanel() {
        this.hideAllSections();
        document.getElementById('admin-panel').classList.remove('hidden');
        document.getElementById('filters').classList.remove('hidden');
        document.getElementById('doctor-list').classList.remove('hidden');
        document.getElementById('admin-chamber').textContent = this.currentAdminChamber;
        this.populateFilters();
        const chamberDoctors = this.getChamberDoctors();
        this.displayDoctors(chamberDoctors);
        this.updateChamberSidebar(chamberDoctors);
    }

    showPatientView() {
        this.hideAllSections();
        document.getElementById('filters').classList.remove('hidden');
        document.getElementById('doctor-list').classList.remove('hidden');
        this.populateFilters();
        this.displayDoctors(this.doctorsData);
        this.updateChamberSidebar(this.doctorsData);
    }

    getChamberDoctors() {
        if (!this.currentAdminChamber) return this.doctorsData;
        return this.doctorsData.filter(doctor => 
            doctor.chambers && doctor.chambers.includes(this.currentAdminChamber)
        );
    }

    // Schedule helpers: every schedule entry is { chamber, day, time: [...] }

    /** Schedule entries of a doctor at one chamber, or at all chambers when chamber is empty. */
    getSchedule(doctor, chamber = '') {
        return (doctor.weekavailability || []).filter(entry => !chamber || entry.chamber === chamber);
    }

    /** A doctor's chamber names, skipping empty ones left by blank spreadsheet rows. */
    getChambers(doctor) {
        return (doctor.chambers || []).filter(Boolean);
    }

    /**
     * Reads a written time such as "9.00 AM", "11 AM - 1PM", "12.00 Noon" or "17:00"
     * and returns { start, end } in minutes from midnight, or null if it has no clock time.
     * A single time counts only at its start (end = start + 1 minute).
     */
    parseTimeRange(text) {
        const pattern = /(\d{1,2})(?:[.:](\d{2}))?\s*(am|pm|noon)?/gi;
        const parts = [...text.matchAll(pattern)].slice(0, 2).map(match => ({
            hour: parseInt(match[1], 10),
            minute: match[2] ? parseInt(match[2], 10) : 0,
            meridiem: (match[3] || '').toLowerCase(),
            is24Hour: !match[3] && text.includes(':')
        }));
        if (parts.length === 0) return null;

        // "12 - 1.30 PM": a part without AM/PM takes it from the part after it
        if (parts.length === 2 && !parts[0].meridiem) parts[0].meridiem = parts[1].meridiem;

        const toMinutes = ({ hour, minute, meridiem, is24Hour }) => {
            if (meridiem === 'noon') return 12 * 60 + minute;
            if (meridiem === 'pm' && hour < 12) hour += 12;
            if (meridiem === 'am' && hour === 12) hour = 0;
            if (!meridiem && !is24Hour) return null; // a bare number, not a time
            return hour * 60 + minute;
        };
        const start = toMinutes(parts[0]);
        if (start === null || start >= 24 * 60) return null;
        const end = parts[1] ? toMinutes(parts[1]) : null;
        return { start, end: end !== null && end > start ? end : start + 1 };
    }

    /** Time filter choices that one written time falls in, e.g. "11 AM - 1PM" -> Morning, Afternoon. */
    getTimePeriods(text) {
        const periods = new Set();
        const lower = text.toLowerCase();
        if (lower.includes('appoin')) periods.add(ON_APPOINTMENT);
        TIME_PERIODS.forEach(period => {
            if (lower.includes(period.name.toLowerCase())) periods.add(period.name);
        });
        const range = this.parseTimeRange(text);
        if (range) {
            TIME_PERIODS.forEach(period => {
                if (range.start < period.end && range.end > period.start) periods.add(period.name);
            });
        }
        return periods;
    }

    /** True when any of a schedule entry's times falls in the chosen time filter. */
    entryMatchesTime(entry, time) {
        return entry.time.some(text => this.getTimePeriods(text).has(time));
    }

    /**
     * Schedule entries matching the given chamber, day and time (each optional).
     * Used so that chamber, day and time filters all match the same entry.
     */
    getMatchingEntries(doctor, { chamber = '', day = '', time = '' }) {
        return this.getSchedule(doctor, chamber).filter(entry =>
            (!day || entry.day === day) && (!time || this.entryMatchesTime(entry, time))
        );
    }

    /** Current values of the five filter dropdowns. */
    getFilterValues() {
        return {
            department: $('#department').val() || '',
            doctorName: $('#doctor').val() || '',
            chamber: $('#chamber').val() || '',
            day: $('#day-filter').val() || '',
            time: $('#time-filter').val() || ''
        };
    }

    /**
     * True when the doctor passes every active filter.
     * Chamber, day and time must match the same schedule entry, so
     * "Monday + Inja Pharmacy + Morning" only finds doctors who are at
     * Inja Pharmacy on Monday morning.
     */
    matchesFilters(doctor, { department, doctorName, chamber, day, time }) {
        if (department && doctor.department !== department) return false;
        if (doctorName && doctor.name !== doctorName) return false;
        if (chamber && !this.getChambers(doctor).includes(chamber)) return false;
        if ((day || time) && this.getMatchingEntries(doctor, { chamber, day, time }).length === 0) return false;
        return true;
    }

    viewAllDoctors() {
        this.populateFilters();
        document.getElementById('filters').classList.remove('hidden');
        document.getElementById('doctor-list').classList.remove('hidden');
        this.displayDoctors(this.doctorsData);
        this.updateChamberSidebar(this.doctorsData);
        this.showSuccess('Showing all doctors in the system');
    }

    // Doctor Management
    showAddDoctorModal() {
        this.hideModal('add-doctor-modal');
        document.getElementById('add-doctor-form').reset();
        this.newDoctorDraft = [];
        document.getElementById('new-doctor-admin-chamber').textContent = this.currentAdminChamber;
        this.renderScheduleList('new-doctor-schedule-list', this.newDoctorDraft);
        this.fillDepartmentOptions();
        this.fillChamberCheckboxes();
        this.showModal('add-doctor-modal');
    }

    /**
     * Lists every known chamber as a checkbox. Chamber names contain commas,
     * so they are picked from a list instead of typed. The admin's own chamber
     * is always ticked, since a new doctor must be visible to that admin.
     */
    fillChamberCheckboxes() {
        const container = document.getElementById('new-doctor-chambers');
        container.innerHTML = '';
        const chamberNames = this.chambersData.map(chamber => chamber.name).filter(Boolean).sort();
        chamberNames.forEach(name => {
            const label = document.createElement('label');
            label.className = 'chamber-checkbox';
            const checkbox = document.createElement('input');
            checkbox.type = 'checkbox';
            checkbox.value = name;
            if (name === this.currentAdminChamber) {
                checkbox.checked = true;
                checkbox.disabled = true;
            }
            label.appendChild(checkbox);
            label.appendChild(document.createTextNode(' ' + name));
            container.appendChild(label);
        });
    }

    /** Adds the day and time chosen in the Add New Doctor form to its availability list. */
    addNewDoctorTime() {
        const dayInput = document.getElementById('new-doctor-day');
        const timeInput = document.getElementById('new-doctor-time');
        if (this.addTimeToDraft(this.newDoctorDraft, dayInput.value, timeInput.value)) {
            this.renderScheduleList('new-doctor-schedule-list', this.newDoctorDraft);
            dayInput.value = '';
            timeInput.value = '';
        }
    }

    getNextDoctorId() {
        const maxId = this.doctorsData.reduce((max, doctor) => {
            const idNum = Number(doctor.id);
            return Number.isFinite(idNum) ? Math.max(max, idNum) : max;
        }, 0);
        return maxId + 1;
    }

    async handleAddDoctor(e) {
        e.preventDefault();
        const name = document.getElementById('new-doctor-name').value.trim().replace(/\s+/g, ' ');
        // Departments are stored in capitals, e.g. "MEDICINE"
        const department = document.getElementById('new-doctor-dept').value.trim().replace(/\s+/g, ' ').toUpperCase();

        // Filters and search find doctors by name, so names must stay unique
        const sameName = this.doctorsData.find(d => d.name.toLowerCase() === name.toLowerCase());
        if (sameName) {
            this.showError(`Another doctor is already called ${sameName.name}`);
            return;
        }

        // A day and time chosen but not yet added with the Add button still counts
        const pendingDay = document.getElementById('new-doctor-day').value;
        const pendingTime = document.getElementById('new-doctor-time').value;
        if (pendingDay && pendingTime) {
            this.addTimeToDraft(this.newDoctorDraft, pendingDay, pendingTime);
        }
        
        const chambers = [...document.querySelectorAll('#new-doctor-chambers input:checked')]
            .map(checkbox => checkbox.value);
        
        if (!chambers.includes(this.currentAdminChamber)) {
            chambers.push(this.currentAdminChamber);
        }

        const newDoctor = {
            id: this.getNextDoctorId(),
            name: name,
            department: department,
            chambers: chambers,
            // The default availability is also this week's schedule
            weekavailability: JSON.parse(JSON.stringify(this.newDoctorDraft)),
            defaultavailability: JSON.parse(JSON.stringify(this.newDoctorDraft))
        };

        this.doctorsData.push(newDoctor);
        this.hideModal('add-doctor-modal');
        this.displayDoctors(this.getChamberDoctors());
        if (await this.saveData()) {
            this.showSuccess(`Doctor ${name} added successfully`);
        }
    }

    /** True when the logged-in admin may change this doctor (the doctor works at the admin's chamber). */
    canEditDoctor(doctor) {
        return this.currentUser === 'admin' && this.getChambers(doctor).includes(this.currentAdminChamber);
    }

    showEditInfoModal(doctorId) {
        const doctor = this.doctorsData.find(d => d.id === doctorId);
        if (!doctor || !this.canEditDoctor(doctor)) return;

        this.editingDoctorId = doctorId;
        document.getElementById('edit-doctor-name').value = doctor.name;
        document.getElementById('edit-doctor-dept').value = doctor.department || '';
        document.getElementById('edit-doctor-chambers').textContent = this.getChambers(doctor).join(', ');

        this.fillDepartmentOptions();
        this.showModal('edit-doctor-modal');
    }

    /** Suggests existing departments in the department boxes, so a typo does not create a new one. */
    fillDepartmentOptions() {
        const departments = [...new Set(this.doctorsData.map(d => d.department).filter(Boolean))].sort();
        const datalist = document.getElementById('department-options');
        datalist.innerHTML = '';
        departments.forEach(department => {
            const option = document.createElement('option');
            option.value = department;
            datalist.appendChild(option);
        });
    }

    async handleEditDoctor(e) {
        e.preventDefault();
        const doctor = this.doctorsData.find(d => d.id === this.editingDoctorId);
        if (!doctor || !this.canEditDoctor(doctor)) return;

        const name = document.getElementById('edit-doctor-name').value.trim().replace(/\s+/g, ' ');
        // Departments are stored in capitals, e.g. "MEDICINE"
        const department = document.getElementById('edit-doctor-dept').value.trim().replace(/\s+/g, ' ').toUpperCase();
        if (!name || !department) {
            this.showError('Please enter both name and department');
            return;
        }

        // Filters and search find doctors by name, so names must stay unique
        const sameName = this.doctorsData.find(d => d.id !== doctor.id && d.name.toLowerCase() === name.toLowerCase());
        if (sameName) {
            this.showError(`Another doctor is already called ${sameName.name}`);
            return;
        }

        doctor.name = name;
        doctor.department = department;
        this.hideModal('edit-doctor-modal');
        this.updateFilterOptions(); // names and departments in the filters may have changed
        this.displayDoctors(this.getChamberDoctors());
        if (await this.saveData()) {
            this.showSuccess(`Doctor ${name} updated successfully`);
        }
    }

    editDoctor(doctorId) {
        const doctor = this.doctorsData.find(d => d.id === doctorId);
        if (!doctor) return;

        this.editingDoctorId = doctorId;
        // Admins edit only their own chamber's times, listed in week order
        this.scheduleDraft = JSON.parse(JSON.stringify(this.getSchedule(doctor, this.currentAdminChamber)))
            .sort((a, b) => DAYS.indexOf(a.day) - DAYS.indexOf(b.day));
        this.closeInlineScheduleForm();
        document.getElementById('schedule-modal-title').textContent =
            `Edit Schedule - ${doctor.name} at ${this.currentAdminChamber}`;
        this.populateScheduleEditor();
        this.showModal('schedule-modal');
    }

    async deleteDoctor(doctorId) {
        const doctor = this.doctorsData.find(d => d.id === doctorId);
        if (!doctor) return;

        if (confirm(`Are you sure you want to delete ${doctor.name}?`)) {
            this.doctorsData = this.doctorsData.filter(d => d.id !== doctorId);
            this.displayDoctors(this.getChamberDoctors());
            if (await this.saveData()) {
                this.showSuccess(`Doctor ${doctor.name} deleted successfully`);
            }
        }
    }

    // Schedule lists, shared by the schedule editor and the Add New Doctor form

    /**
     * Adds a day and time to a schedule list at the admin's chamber, kept in week order.
     * Returns false (and shows a message) when the day or time is missing.
     */
    addTimeToDraft(draft, day, time) {
        if (!day || !time) {
            this.showError('Please select both day and time');
            return false;
        }

        // Add the time to an existing day, or create the day
        const existingDay = draft.find(entry => entry.day === day);
        if (existingDay) {
            if (!existingDay.time.includes(time)) {
                existingDay.time.push(time);
                // Times from the time picker ("09:30", "18:00") sort correctly as text
                if (existingDay.time.every(t => /^\d{2}:\d{2}$/.test(t))) existingDay.time.sort();
            }
        } else {
            draft.push({ chamber: this.currentAdminChamber, day: day, time: [time] });
        }

        draft.sort((a, b) => DAYS.indexOf(a.day) - DAYS.indexOf(b.day));
        return true;
    }

    /**
     * Shows a schedule list in the element with listId, each item with a Remove button.
     * onRemove, if given, runs after an item is removed (the schedule pop-up saves then).
     */
    renderScheduleList(listId, draft, onRemove = null) {
        const scheduleList = document.getElementById(listId);
        scheduleList.innerHTML = '';

        if (draft.length === 0) {
            scheduleList.innerHTML = '<p class="text-center">No schedule set</p>';
            return;
        }

        draft.forEach((schedule, index) => {
            const scheduleItem = document.createElement('div');
            scheduleItem.className = 'schedule-item';
            scheduleItem.innerHTML = `
                <div>
                    <span class="schedule-time">${this.escapeHtml(schedule.day)}</span>
                    <span>: ${this.escapeHtml(this.formatTimeArray(schedule.time) || 'Time not given')}</span>
                </div>
                <button type="button" class="btn-danger">Remove</button>
            `;
            scheduleItem.querySelector('button').addEventListener('click', () => {
                draft.splice(index, 1);
                this.renderScheduleList(listId, draft, onRemove);
                if (onRemove) onRemove();
            });
            scheduleList.appendChild(scheduleItem);
        });
    }

    // Schedule pop-up: every add and remove is saved straight away

    populateScheduleEditor() {
        this.renderScheduleList('schedule-list', this.scheduleDraft, () => this.saveSchedule('Time removed'));
    }

    /** Shows the in-place day and time entry under the list. */
    openInlineScheduleForm() {
        document.getElementById('new-schedule-day').value = '';
        document.getElementById('new-schedule-time').value = '';
        document.getElementById('inline-schedule-form').classList.remove('hidden');
        document.getElementById('add-schedule-btn').classList.add('hidden');
        document.getElementById('new-schedule-day').focus();
    }

    closeInlineScheduleForm() {
        document.getElementById('inline-schedule-form').classList.add('hidden');
        document.getElementById('add-schedule-btn').classList.remove('hidden');
    }

    isInlineScheduleFormOpen() {
        return !document.getElementById('inline-schedule-form').classList.contains('hidden');
    }

    /**
     * A click anywhere outside the in-place entry saves it.
     * - day and time both chosen: the time is added and saved
     * - nothing chosen: the entry just closes
     * - only one chosen: a message asks for the other, unless the click closes the pop-up
     */
    handleClickOutsideInlineForm(e) {
        if (!this.isInlineScheduleFormOpen()) return;
        const form = document.getElementById('inline-schedule-form');
        if (form.contains(e.target)) return;

        const day = document.getElementById('new-schedule-day').value;
        const time = document.getElementById('new-schedule-time').value;
        const closesPopup = e.target.id === 'schedule-modal' || e.target.id === 'close-schedule'
            || e.target.closest('#schedule-modal .close');

        if (day && time) {
            this.addTimeToDraft(this.scheduleDraft, day, time);
            this.closeInlineScheduleForm();
            this.populateScheduleEditor();
            this.saveSchedule('Time added');
        } else if ((!day && !time) || closesPopup) {
            this.closeInlineScheduleForm();
        } else {
            this.showError('Please select both day and time');
        }
    }

    /** Writes the pop-up's times into the doctor's schedule and saves output.json. */
    async saveSchedule(message) {
        const doctor = this.doctorsData.find(d => d.id === this.editingDoctorId);
        if (!doctor) return;

        // Replace this chamber's times in both this week's and the default schedule;
        // times at the doctor's other chambers stay as they are
        const chamber = this.currentAdminChamber;
        const withDraft = schedule => (schedule || [])
            .filter(entry => entry.chamber !== chamber)
            .concat(JSON.parse(JSON.stringify(this.scheduleDraft)));
        doctor.weekavailability = withDraft(doctor.weekavailability);
        doctor.defaultavailability = withDraft(doctor.defaultavailability);
        this.displayDoctors(this.getChamberDoctors());
        if (await this.saveData()) {
            this.showSuccess(`${message} and saved`);
        }
    }

    // Search and Filters
    populateFilters() {
        // Clear all filters first
        const deptSelect = document.getElementById('department');
        const doctorSelect = document.getElementById('doctor');
        const chamberSelect = document.getElementById('chamber');
        const daySelect = document.getElementById('day-filter');
        const timeSelect = document.getElementById('time-filter');
        
        if (timeSelect) timeSelect.value = '';
        if (deptSelect) deptSelect.value = '';
        if (doctorSelect) doctorSelect.value = '';
        if (chamberSelect) chamberSelect.value = '';
        if (daySelect) daySelect.value = '';
        
        // Initial population with all options
        this.updateFilterOptions();
        
        // Setup dynamic filter event listeners (only if not already set up)
        // We check by looking for existing listeners - simple approach is to remove and re-add
        this.setupDynamicFilters();
    }

    setupDynamicFilters() {
        // Use jQuery to bind Select2 change events
        // Remove any existing handlers first to avoid duplicates
        $('#department').off('change.select2');
        $('#doctor').off('change.select2');
        $('#chamber').off('change.select2');
        $('#day-filter').off('change.select2');
        $('#time-filter').off('change.select2');
        
        // Also listen to native change events as fallback
        $('#department').off('change');
        $('#doctor').off('change');
        $('#chamber').off('change');
        $('#day-filter').off('change');
        $('#time-filter').off('change');
        
        // Bind new handlers
        $('#department').on('change.select2 change', () => {
            if (!this.updatingFilters) {
                this.updateFilterOptions('department');
            }
        });

        $('#doctor').on('change.select2 change', () => {
            if (!this.updatingFilters) {
                this.updateFilterOptions('doctor');
            }
        });

        $('#chamber').on('change.select2 change', () => {
            if (!this.updatingFilters) {
                this.updateFilterOptions('chamber');
            }
        });

        $('#day-filter').on('change.select2 change', () => {
            if (!this.updatingFilters) {
                this.updateFilterOptions('day');
            }
        });

        $('#time-filter').on('change.select2 change', () => {
            if (!this.updatingFilters) {
                this.updateFilterOptions('time');
            }
        });
    }

    updateFilterOptions(changedFilter = null) {
        this.updatingFilters = true; // Prevent recursive updates
        
        // Use jQuery to get Select2 values (more reliable)
        const departmentValue = $('#department').val() || '';
        const doctorValue = $('#doctor').val() || '';
        const chamberValue = $('#chamber').val() || '';
        const dayValue = $('#day-filter').val() || '';
        const timeValue = $('#time-filter').val() || '';
        

        // Get base dataset (admin sees only their chamber doctors, patient sees all)
        let baseDoctors = this.currentUser === 'admin' ? this.getChamberDoctors() : this.doctorsData;
        
        // Safety check - ensure we have data
        if (!baseDoctors || baseDoctors.length === 0) {
            console.warn('No doctor data available for filtering');
            this.updatingFilters = false;
            return;
        }

        // Build available options for each filter based on current selections
        const availableDepartments = new Set();
        const availableDoctors = new Map();
        const availableChambers = new Set();
        const availableDays = new Set();
        const availableTimes = new Set();

        // Keep the doctors that match every active filter
        const filters = this.getFilterValues();
        const filteredDoctors = baseDoctors.filter(doctor => this.matchesFilters(doctor, filters));

        // Build available options from filtered doctors
        // filteredDoctors contains doctors that match current filter criteria
        filteredDoctors.forEach(doctor => {
            // Add all departments from filtered doctors
            availableDepartments.add(doctor.department);

            // Add all doctor names from filtered doctors
            availableDoctors.set(doctor.name, doctor.department);

            // Each list offers only choices that still match the other active filters
            // Chambers: with a day or time chosen, only chambers the doctor is at then
            if (dayValue || timeValue) {
                this.getMatchingEntries(doctor, { day: dayValue, time: timeValue })
                    .forEach(entry => availableChambers.add(entry.chamber));
            } else {
                this.getChambers(doctor).forEach(chamber => availableChambers.add(chamber));
            }

            // Days: limited by the chosen chamber and time
            this.getMatchingEntries(doctor, { chamber: chamberValue, time: timeValue })
                .forEach(entry => availableDays.add(entry.day));

            // Times: limited by the chosen chamber and day
            this.getMatchingEntries(doctor, { chamber: chamberValue, day: dayValue })
                .forEach(entry => entry.time.forEach(text =>
                    this.getTimePeriods(text).forEach(period => availableTimes.add(period))));
        });

        // If filter was cleared, reset dependent filters
        if (changedFilter) {
            const changedFilterValue = $('#' + changedFilter).val() || '';
            if (changedFilterValue === '') {
                // If department was cleared and doctor was selected, clear doctor too if invalid
                if (changedFilter === 'department' && doctorValue) {
                    // Keep doctor if its department is still in available departments
                    if (!availableDepartments.has(availableDoctors.get(doctorValue))) {
                        $('#doctor').val('').trigger('change.select2');
                    }
                }
            }
        }

        // Update dropdowns with available options, preserving current values if they're still valid
        const deptValueToUse = availableDepartments.has(departmentValue) ? departmentValue : '';
        const doctorValueToUse = availableDoctors.has(doctorValue) ? doctorValue : '';
        const chamberValueToUse = availableChambers.has(chamberValue) ? chamberValue : '';
        const dayValueToUse = availableDays.has(dayValue) ? dayValue : '';
        const timeValueToUse = availableTimes.has(timeValue) ? timeValue : '';

        this.populateDropdown('department', [...availableDepartments].sort(), deptValueToUse);
        this.populateDropdown('doctor', [...availableDoctors.keys()].sort(), doctorValueToUse);
        this.populateDropdown('chamber', [...availableChambers].sort(), chamberValueToUse);
        this.populateDropdown('day-filter', [...availableDays].sort((a, b) => DAYS.indexOf(a) - DAYS.indexOf(b)), dayValueToUse);
        this.populateDropdown('time-filter', TIME_FILTER_OPTIONS.filter(option => availableTimes.has(option)), timeValueToUse);

        // Update sidebar when filters change (but only if we're not in the middle of an update)
        if (changedFilter) {
            // Only update sidebar if at least one filter is active
            const current = this.getFilterValues();
            if (current.department || current.doctorName || current.chamber || current.day || current.time) {
                const sidebarFilteredDoctors = baseDoctors.filter(doctor => this.matchesFilters(doctor, current));
                this.updateChamberSidebar(sidebarFilteredDoctors);
            } else {
                // No filters active, show all chambers
                this.updateChamberSidebar();
            }
        }
        
        // Auto-update department when doctor is selected (after flag is reset)
        if (changedFilter === 'doctor' && doctorValueToUse && availableDoctors.has(doctorValueToUse)) {
            const selectedDoctorDept = availableDoctors.get(doctorValueToUse);
            if (selectedDoctorDept && departmentValue !== selectedDoctorDept) {
                // Update the dropdown value without triggering recursive updates
                const prevFlag = this.updatingFilters;
                this.updatingFilters = true;
                $('#department').val(selectedDoctorDept).trigger('change.select2');
                this.updatingFilters = prevFlag;
            }
        }

        this.updatingFilters = false; // Re-enable filter updates after all dependent updates
    }

    populateDropdown(selectId, options, preserveValue = null) {
        const select = document.getElementById(selectId);
        if (!select) return; // Safety check
        
        const currentValue = preserveValue !== null ? preserveValue : (select.value || '');
        
        // Store if current value exists in new options
        const valueExists = options.length > 0 && currentValue && options.includes(currentValue);
        
        // Get proper label
        const labels = {
            'department': 'Department',
            'doctor': 'Doctor',
            'chamber': 'Chamber',
            'day-filter': 'Day',
            'time-filter': 'Time'
        };
        const label = labels[selectId] || selectId;
        
        // Destroy Select2 before modifying DOM
        if ($(select).hasClass('select2-hidden-accessible')) {
            $(select).select2('destroy');
        }
        
        // Clear and populate options
        select.innerHTML = `<option value="">-- Select ${label} --</option>`;
        
        if (options.length === 0) {
            // If no options, add a placeholder
            const noOption = document.createElement('option');
            noOption.value = '';
            noOption.textContent = `No ${label.toLowerCase()} found`;
            noOption.disabled = true;
            select.appendChild(noOption);
        } else {
            options.forEach(option => {
                const optionElement = document.createElement('option');
                optionElement.value = option;
                optionElement.textContent = option;
                select.appendChild(optionElement);
            });
        }
        
        // Set value before reinitializing Select2
        if (valueExists && currentValue) {
            select.value = currentValue;
        } else {
            select.value = '';
        }
        
        // Reinitialize Select2
        $(select).select2({
            placeholder: `Select ${label}`,
            allowClear: true
        });
        
        // Reattach event listeners after Select2 reinitialization
        const filterNames = { 'day-filter': 'day', 'time-filter': 'time' };
        if (['department', 'doctor', 'chamber', 'day-filter', 'time-filter'].includes(selectId)) {
            $(select).off('change.select2 change');
            $(select).on('change.select2 change', () => {
                if (!this.updatingFilters) {
                    this.updateFilterOptions(filterNames[selectId] || selectId);
                }
            });
        }
    }

    searchDoctors() {
        const filters = this.getFilterValues();
        const baseDoctors = this.currentUser === 'admin' ? this.getChamberDoctors() : this.doctorsData;
        const filteredDoctors = baseDoctors.filter(doctor => this.matchesFilters(doctor, filters));

        this.displayDoctors(filteredDoctors);
        this.updateChamberSidebar(filteredDoctors);
    }

    updateChamberSidebar(filteredDoctors = null) {
        const sidebar = document.getElementById('chamber-sidebar');
        if (!sidebar) return;

        // If no filtered doctors provided, use all doctors
        if (!filteredDoctors) {
            filteredDoctors = this.currentUser === 'admin' ? this.getChamberDoctors() : this.doctorsData;
        }

        // Get unique chambers from filtered doctors
        const chamberNames = new Set();
        filteredDoctors.forEach(doctor => {
            this.getChambers(doctor).forEach(chamber => chamberNames.add(chamber));
        });

        if (chamberNames.size === 0) {
            sidebar.innerHTML = '<p class="no-chambers">No chambers found for the selected filters</p>';
            return;
        }

        // Build chamber items with details from chambersData
        let sidebarHTML = '';
        const sortedChambers = [...chamberNames].sort();

        sortedChambers.forEach(chamberName => {
            const chamberData = this.chambersData.find(c => c.name === chamberName);
            const phoneTexts = this.getChamberInfo(chamberName).phone;
            
            // Try to extract address from chamber name if it contains location info
            // Otherwise use the chamber name itself or a default message
            let address = 'Address not available';
            if (chamberData && chamberData.address) {
                address = chamberData.address;
            } else {
                // Extract location from name if it contains location indicators
                const locationMatch = chamberName.match(/\((.*?)\)|U\.N\.Pur|Champadanga|Rajbalhat|Jangipara/i);
                if (locationMatch) {
                    const location = locationMatch[1] || locationMatch[0];
                    address = location;
                } else {
                    // Use chamber name as address hint
                    address = chamberName;
                }
            }

            sidebarHTML += `
                <div class="chamber-item">
                    <div class="chamber-name">${this.escapeHtml(chamberName)}</div>
                    <div class="chamber-details">
                        ${this.renderPhoneList(phoneTexts)}
                        <div class="chamber-detail-item address">
                            <strong>Location:</strong>
                            <span>${this.escapeHtml(address)}</span>
                        </div>
                    </div>
                </div>
            `;
        });

        sidebar.innerHTML = sidebarHTML;
    }

    clearFilters() {
        $('#department').val('').trigger('change.select2');
        $('#doctor').val('').trigger('change.select2');
        $('#chamber').val('').trigger('change.select2');
        $('#day-filter').val('').trigger('change.select2');
        $('#time-filter').val('').trigger('change.select2');
        this.searchDoctors();
        this.updateChamberSidebar(); // Show all chambers when filters are cleared
    }

    // Display Functions
    displayDoctors(doctors) {
        const doctorGrid = document.getElementById('doctor-grid');
        doctorGrid.innerHTML = '';

        if (doctors.length === 0) {
            doctorGrid.innerHTML = '<p class="text-center">No doctors found</p>';
            return;
        }

        doctors.forEach(doctor => {
            const doctorCard = this.createDoctorCard(doctor);
            doctorGrid.appendChild(doctorCard);
        });
    }

    createDoctorCard(doctor) {
        const card = document.createElement('div');
        card.className = 'doctor-card';

        const chambers = this.getChambers(doctor);
        const chambersHtml = chambers.length > 0
            ? chambers.map(chamber => {
                const info = this.getChamberInfo(chamber);
                const address = info.address
                    ? `<div class="chamber-address">${this.escapeHtml(info.address)}</div>` : '';
                return `
                    <div class="chamber-block">
                        <div class="chamber-name">${this.escapeHtml(chamber)}</div>
                        ${this.renderPhoneList(info.phone)}
                        ${address}
                        ${this.renderScheduleTable(doctor, chamber)}
                    </div>
                `;
            }).join('') : '<p class="schedule-empty">No chambers assigned</p>';

        const isAdmin = this.currentUser === 'admin';
        const canEdit = isAdmin && (!this.currentAdminChamber || 
            (doctor.chambers && doctor.chambers.includes(this.currentAdminChamber)));

        card.innerHTML = `
            <div class="doctor-header">
                <div>
                    <div class="doctor-name">${this.escapeHtml(doctor.name)}</div>
                    <div class="doctor-department">${this.escapeHtml(doctor.department || 'Department not set')}</div>
                </div>
                ${canEdit ? `
                    <div class="doctor-actions">
                        <button class="btn-info" onclick="doctorSystem.showEditInfoModal(${doctor.id})">Edit Info</button>
                        <button class="btn-primary" onclick="doctorSystem.editDoctor(${doctor.id})">Edit Schedule</button>
                        <button class="btn-danger" onclick="doctorSystem.deleteDoctor(${doctor.id})">Delete</button>
                    </div>
                ` : ''}
            </div>
            <div class="doctor-info">
                ${chambersHtml}
            </div>
        `;

        return card;
    }

    getChamberInfo(chamberName) {
        const chamber = this.chambersData.find(c => c.name === chamberName);
        if (!chamber) {
            return { phone: [], address: '' };
        }
        const phone = Array.isArray(chamber.phone) ? chamber.phone : (chamber.phone ? [chamber.phone] : []);
        const address = chamber.address || '';
        return { phone, address };
    }

    // ---------- Display helpers ----------

    /** Makes text safe to put inside HTML. */
    escapeHtml(text) {
        return String(text ?? '').replace(/[&<>"']/g, ch =>
            ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
    }

    /** Minutes from midnight as "9 AM" or "1:30 PM". */
    formatMinutes(minutes) {
        const hour24 = Math.floor(minutes / 60) % 24;
        const minute = minutes % 60;
        const hour12 = hour24 % 12 || 12;
        const ampm = hour24 < 12 ? 'AM' : 'PM';
        return minute ? `${hour12}:${String(minute).padStart(2, '0')} ${ampm}` : `${hour12} ${ampm}`;
    }

    /**
     * Writes one stored time in a single style:
     * "9.00 am" -> "9 AM", "12 PM 1.30 PM" -> "12 PM – 1:30 PM", "17:00" -> "5 PM",
     * "10.00 AM Onwards" -> "10 AM onwards", "on appoinment" -> "On appointment".
     */
    formatTimeText(text) {
        let cleaned = String(text || '').trim().replace(/appoin?t?ment/gi, 'appointment');
        if (!cleaned) return '';

        // Only clock times (and "-", "to")? Show as a single time or a range
        const onlyTimes = cleaned.replace(/\d{1,2}([.:]\d{2})?|am|pm|noon|to|[-–\s]/gi, '') === '';
        const range = this.parseTimeRange(cleaned);
        if (onlyTimes && range) {
            const isRange = range.end !== range.start + 1;
            return isRange
                ? `${this.formatMinutes(range.start)} – ${this.formatMinutes(range.end)}`
                : this.formatMinutes(range.start);
        }

        // Words as well: tidy each clock time and keep the words
        cleaned = cleaned.replace(/(\d{1,2})(?:[.:](\d{2}))?\s*(am|pm|noon)\b/gi, match => {
            const time = this.parseTimeRange(match);
            return time ? this.formatMinutes(time.start) : match;
        });
        cleaned = cleaned.replace(/\bonwards\b/i, 'onwards');
        return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
    }

    /** A day's times as one line, e.g. "9 AM, 6 PM – 8 PM" (used in the schedule editor). */
    formatTimeArray(times) {
        if (!Array.isArray(times)) return '';
        return times.map(time => this.formatTimeText(time)).filter(Boolean).join(', ');
    }

    /**
     * Turns stored phone text into separate numbers. Handles:
     * - several numbers split by "/"          "9093097523 / 9733585032"
     * - short endings that reuse a number     "8609004549/50/69" -> ...4549, ...4550, ...4569
     * - landlines with an STD code             "(03212)255288", "03212259444"
     * - WhatsApp marks                         "9933809190(Wh)"
     * Returns [{ display, tel, whatsapp }].
     */
    parsePhoneNumbers(phoneTexts) {
        const numbers = [];
        phoneTexts.forEach(text => {
            let lastFull = '';
            String(text).split('/').forEach(part => {
                const whatsapp = /\(\s*wh\s*\)/i.test(part);
                const std = part.match(/\(\s*(0\d{2,4})\s*\)/);
                let digits = part.replace(/\(\s*wh\s*\)/i, '').replace(/\D/g, '');
                if (!digits) return;

                if (digits.length <= 4 && lastFull.length > digits.length) {
                    digits = lastFull.slice(0, -digits.length) + digits; // short ending
                } else {
                    lastFull = digits;
                }

                let display = digits;
                if (std) {
                    display = `${std[1]} ${digits.slice(std[1].length)}`;
                } else if (/^0\d{10}$/.test(digits)) {
                    display = `${digits.slice(0, 5)} ${digits.slice(5)}`;   // 03212 259444
                } else if (/^[6-9]\d{9}$/.test(digits)) {
                    display = `${digits.slice(0, 5)} ${digits.slice(5)}`;   // 97353 02996
                }
                const tel = '+91' + digits.replace(/^0/, '');
                if (!numbers.some(n => n.tel === tel)) numbers.push({ display, tel, whatsapp });
            });
        });
        return numbers;
    }

    /** Phone numbers as a list of tap-to-call links. */
    renderPhoneList(phoneTexts) {
        const numbers = this.parsePhoneNumbers(phoneTexts || []);
        if (numbers.length === 0) return '<div class="phone-list phone-none">Phone not available</div>';
        return `
            <ul class="phone-list">
                ${numbers.map(n => `
                    <li>
                        <a href="tel:${n.tel}">${this.escapeHtml(n.display)}</a>
                        ${n.whatsapp ? '<span class="phone-tag">WhatsApp</span>' : ''}
                    </li>`).join('')}
            </ul>`;
    }

    /**
     * A doctor's days at one chamber, one row per day in week order, with all of that
     * day's times. Today's row is highlighted.
     */
    renderScheduleTable(doctor, chamber) {
        const schedule = this.getSchedule(doctor, chamber);
        if (schedule.length === 0) {
            // A doctor with no fixed days may carry a note such as "On appointment"
            return `<p class="schedule-empty">${this.escapeHtml(doctor.note || 'Days not known')}</p>`;
        }

        // Merge entries for the same day; keep each time once, earliest first
        const timesByDay = new Map();
        schedule.forEach(entry => {
            const times = timesByDay.get(entry.day) || [];
            entry.time.filter(t => t && t.trim()).forEach(t => { if (!times.includes(t)) times.push(t); });
            timesByDay.set(entry.day, times);
        });
        const startOf = text => (this.parseTimeRange(text) || { start: 24 * 60 }).start;
        const today = DAYS[(new Date().getDay() + 6) % 7]; // getDay(): Sunday = 0

        const rows = DAYS.filter(day => timesByDay.has(day)).map(day => {
            const times = [...new Set(timesByDay.get(day)
                .sort((a, b) => startOf(a) - startOf(b))
                .map(t => this.formatTimeText(t)))];
            const timesHtml = times.length
                ? times.map(t => `<span class="time-slot">${this.escapeHtml(t)}</span>`).join('')
                : '<span class="time-missing">Time not given</span>';
            const isToday = day === today;
            return `
                <tr${isToday ? ' class="is-today"' : ''}>
                    <th scope="row">${day}${isToday ? ' <span class="today-tag">Today</span>' : ''}</th>
                    <td><div class="time-slots">${timesHtml}</div></td>
                </tr>`;
        }).join('');
        return `<table class="schedule-table"><tbody>${rows}</tbody></table>`;
    }

    // Modal Management
    showModal(modalId) {
        const modal = document.getElementById(modalId);
        if (modal) {
            modal.classList.remove('hidden');
            document.body.style.overflow = 'hidden';
        }
    }

    hideModal(modalId) {
        const modal = document.getElementById(modalId);
        if (modal) {
            modal.classList.add('hidden');
            document.body.style.overflow = 'auto';
        }
    }

    hideAllSections() {
        document.getElementById('login-section').classList.add('hidden');
        document.getElementById('admin-panel').classList.add('hidden');
        document.getElementById('filters').classList.add('hidden');
        document.getElementById('doctor-list').classList.add('hidden');
    }

    // Notification System
    showSuccess(message) {
        this.showNotification(message, 'success');
    }

    showError(message) {
        this.showNotification(message, 'error');
    }

    showInfo(message) {
        this.showNotification(message, 'info');
    }

    showNotification(message, type = 'info') {
        // Create notification element
        const notification = document.createElement('div');
        notification.className = `notification notification-${type}`;
        notification.textContent = message;
        
        // Style the notification
        Object.assign(notification.style, {
            position: 'fixed',
            top: '20px',
            right: '20px',
            padding: '1rem 1.5rem',
            borderRadius: '8px',
            color: 'white',
            fontWeight: '600',
            zIndex: '10000',
            transform: 'translateX(100%)',
            transition: 'transform 0.3s ease',
            maxWidth: '300px'
        });

        // Set background color based on type
        const colors = {
            success: '#10b981',
            error: '#ef4444',
            info: '#06b6d4'
        };
        notification.style.backgroundColor = colors[type] || colors.info;

        document.body.appendChild(notification);

        // Animate in
        setTimeout(() => {
            notification.style.transform = 'translateX(0)';
        }, 100);

        // Remove after 3 seconds
        setTimeout(() => {
            notification.style.transform = 'translateX(100%)';
            setTimeout(() => {
                if (notification.parentNode) {
                    notification.parentNode.removeChild(notification);
                }
            }, 300);
        }, 3000);
    }
}

// Initialize the system when DOM is loaded
document.addEventListener('DOMContentLoaded', () => {
    // Enable Select2 for all dropdowns
    $('.select2').select2({
        placeholder: 'Select an option',
        allowClear: true
    });

    // Initialize the doctor management system
    window.doctorSystem = new DoctorManagementSystem();
});