if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
        navigator.serviceWorker.register('/sw.js').catch(err => console.error('Service Worker registration failed:', err));
    });
}

// Names come from users and from the network, so they must never be read as HTML
function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
}

const findPrinter = (ip) => cachedPrinters.find(p => p.ip === ip);
const moonrakerUrl = (printer, path) => `http://${printer.ip}:${printer.port || 7125}${path}`;

// Sends JSON to the Moonitor server; shows the server's message and returns false on failure
async function saveToServer(url, method, body) {
    try {
        const res = await fetch(url, {
            method,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body)
        });
        if (res.ok) return true;
        const data = await res.json().catch(() => ({}));
        alert(data.error || 'Could not save the printer.');
    } catch (e) {
        alert('Could not reach the Moonitor server.');
    }
    return false;
}

let sockets = {};
let foundDiscoveredPrinters = [];
let cachedPrinters = [];
let currentScreen = 0;
let highlightedIp = null;
const PRINTERS_PER_SCREEN = 9;

// Cycle Mode State Variables
let isCycling = false;
let cycleIntervalId = null;
let cycleSecondsRemaining = 15;
let isHoveredOrActive = false;

// Status Debounce Timers
let printerStatusTimeouts = {};

// Preset themes. ink = outlines and hard shadows, accent2 = title/tag highlight colour.
const DEFAULT_THEME = 'kanrog';
const THEME_PRESETS = {
    kanrog:    { name: 'Kanrog',         bg: '#615c8d', surface: '#f1f1f3', accent: '#9734ff', text: '#1d1726', btnText: '#ffffff', ink: '#1d1726', accent2: '#ffd04d' },
    moonitor:  { name: 'Moonitor Dark',  bg: '#1e1e2e', surface: '#313244', accent: '#89b4fa', text: '#cdd6f4', btnText: '#1e1e2e', ink: '#0b0b12', accent2: '#f9e2af' },
    cyberpunk: { name: 'Cyberpunk Neon', bg: '#09090b', surface: '#18181b', accent: '#f43f5e', text: '#fafafa', btnText: '#09090b', ink: '#22d3ee', accent2: '#facc15' },
    emerald:   { name: 'Emerald Mint',   bg: '#064e3b', surface: '#065f46', accent: '#34d399', text: '#ecfdf5', btnText: '#064e3b', ink: '#011c15', accent2: '#fde68a' },
    sunset:    { name: 'Sunset Ember',   bg: '#291b1a', surface: '#3d2624', accent: '#fb923c', text: '#ffedd5', btnText: '#291b1a', ink: '#0d0605', accent2: '#fde047' },
    monolith:  { name: 'Monolith',       bg: '#111111', surface: '#222222', accent: '#e2e8f0', text: '#f8fafc', btnText: '#111111', ink: '#f8fafc', accent2: '#a3a3a3' },
    purple:    { name: 'Purple Vibe',    bg: '#1e1b4b', surface: '#312e81', accent: '#c084fc', text: '#f3e8ff', btnText: '#1e1b4b', ink: '#0a0820', accent2: '#fde68a' }
};
const THEME_KEYS = ['bg', 'surface', 'accent', 'text', 'btnText', 'ink', 'accent2'];
const THEME_STORAGE = { bg: 'bg', surface: 'surface', accent: 'accent', text: 'text', btnText: 'btn-text', ink: 'ink', accent2: 'accent2' };
const THEME_PICKERS = { bg: 'picker-bg', surface: 'picker-surface', accent: 'picker-accent', text: 'picker-text', btnText: 'picker-btn-text', ink: 'picker-ink', accent2: 'picker-accent2' };

document.addEventListener('DOMContentLoaded', () => {
    loadSavedTheme();
    loadCycleIntervalSetting();
    loadRamToggleSetting();
    initSystemStatsPoll();
    loadPrinters();

    // Mobile tap-to-close logic: Closes the overlay if you tap outside of it on touch devices
    document.addEventListener('click', (e) => {
        if (!window.matchMedia('(hover: hover)').matches) {
            const isInteractive = e.target.closest('button, input, select');
            const isOverlay = e.target.closest('.card-overlay');
            const isFeed = e.target.closest('.webcam-feed, .webcam-video, .camera-status, .camera-disabled-placeholder');

            if (isOverlay && !isInteractive) {
                document.querySelectorAll('.card.touch-active').forEach(c => c.classList.remove('touch-active'));
            }
            else if (!isOverlay && !isFeed) {
                document.querySelectorAll('.card.touch-active').forEach(c => c.classList.remove('touch-active'));
            }
        }
    });
});

// --- Theme & Settings Management ---

function loadSavedTheme() {
    renderThemeButtons();
    const savedType = localStorage.getItem('moonitor-theme-type');

    if (savedType === 'custom') {
        // Palettes saved before outline/highlight colours existed fall back to sensible values
        const fallback = { ...THEME_PRESETS.moonitor, ink: '#000000', accent2: null };
        const customTheme = {};
        THEME_KEYS.forEach(k => {
            customTheme[k] = localStorage.getItem(`moonitor-custom-${THEME_STORAGE[k]}`) || fallback[k];
        });
        if (!customTheme.accent2) customTheme.accent2 = customTheme.accent;
        applyThemeValues(customTheme, false);
        setPickerValues(customTheme);
        markActiveTheme('custom');
    } else if (savedType && THEME_PRESETS[savedType]) {
        applyPresetTheme(savedType, false);
    } else {
        applyPresetTheme(DEFAULT_THEME, false);
    }
}

function renderThemeButtons() {
    const container = document.getElementById('theme-buttons');
    if (!container) return;
    container.innerHTML = Object.entries(THEME_PRESETS).map(([key, t]) => `
        <button class="theme-btn" data-theme="${key}" onclick="applyPresetTheme('${key}')">
            <span class="theme-swatches"><i style="background:${t.bg}"></i><i style="background:${t.surface}"></i><i style="background:${t.accent}"></i><i style="background:${t.accent2}"></i></span>
            ${t.name}
        </button>`).join('');
}

function markActiveTheme(key) {
    document.querySelectorAll('.theme-btn').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.theme === key);
    });
}

// Dark text on light colours, white text on dark ones
function readableTextOn(hex) {
    let c = hex.replace('#', '');
    if (c.length === 3) c = c.split('').map(x => x + x).join('');
    const [r, g, b] = [0, 2, 4].map(i => {
        const v = parseInt(c.substr(i, 2), 16) / 255;
        return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    });
    const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    // 0.179 is where dark and white text have equal WCAG contrast
    return luminance > 0.179 ? '#1d1726' : '#ffffff';
}

function loadCycleIntervalSetting() {
    const saved = localStorage.getItem('moonitor-cycle-interval');
    const val = saved ? parseInt(saved) : 15;
    const input = document.getElementById('setting-cycle-interval');
    if (input) input.value = val;
    return val;
}

function saveCycleInterval() {
    const input = document.getElementById('setting-cycle-interval');
    if (input) {
        localStorage.setItem('moonitor-cycle-interval', input.value);
    }
}

function loadRamToggleSetting() {
    const show = localStorage.getItem('moonitor-show-ram') === 'true';
    const checkbox = document.getElementById('setting-show-ram');
    if (checkbox) checkbox.checked = show;
    
    const container = document.getElementById('header-ram-stats');
    if (container) container.style.display = show ? 'flex' : 'none';
}

function saveRamToggle() {
    const checkbox = document.getElementById('setting-show-ram');
    const show = checkbox ? checkbox.checked : false;
    localStorage.setItem('moonitor-show-ram', show);
    
    const container = document.getElementById('header-ram-stats');
    if (container) container.style.display = show ? 'flex' : 'none';
}

function initSystemStatsPoll() {
    setInterval(async () => {
        const show = localStorage.getItem('moonitor-show-ram') === 'true';
        if (!show) return;

        try {
            const res = await fetch('/api/system/stats');
            if (!res.ok) return;
            const data = await res.json();

            const moonitorMB = (data.moonitorRss / (1024 * 1024)).toFixed(1);
            const systemUsedGB = (data.systemUsed / (1024 * 1024 * 1024)).toFixed(1);
            const systemTotalGB = (data.systemTotal / (1024 * 1024 * 1024)).toFixed(1);

            const mEl = document.getElementById('stat-moonitor-ram');
            const sEl = document.getElementById('stat-system-ram');

            if (mEl) mEl.textContent = `${moonitorMB} MB`;
            if (sEl) sEl.textContent = `${systemUsedGB}/${systemTotalGB}GB (${data.systemPct}%)`;
        } catch (e) {
            // Fail silently if server is momentarily unreachable
        }
    }, 5000);
}

function applyPresetTheme(themeKey, save = true) {
    const theme = THEME_PRESETS[themeKey];
    if (!theme) return;

    applyThemeValues(theme, false);
    setPickerValues(theme);
    markActiveTheme(themeKey);

    if (save) {
        localStorage.setItem('moonitor-theme-type', themeKey);
    }
}

function applyThemeValues(theme, save = true) {
    const root = document.documentElement;
    root.style.setProperty('--bg', theme.bg);
    root.style.setProperty('--surface', theme.surface);
    root.style.setProperty('--accent', theme.accent);
    root.style.setProperty('--text', theme.text);
    root.style.setProperty('--btn-text', theme.btnText);
    root.style.setProperty('--ink', theme.ink);
    root.style.setProperty('--accent2', theme.accent2);
    root.style.setProperty('--on-accent2', readableTextOn(theme.accent2));
    root.style.setProperty('--overlay-bg', hexToRgba(theme.surface, 0.92));

    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) metaTheme.setAttribute('content', theme.bg);

    if (save) {
        localStorage.setItem('moonitor-theme-type', 'custom');
        THEME_KEYS.forEach(k => localStorage.setItem(`moonitor-custom-${THEME_STORAGE[k]}`, theme[k]));
        markActiveTheme('custom');
    }
}

function triggerCustomUpdate() {
    const customTheme = {};
    THEME_KEYS.forEach(k => { customTheme[k] = document.getElementById(THEME_PICKERS[k]).value; });
    applyThemeValues(customTheme, true);
}

function setPickerValues(theme) {
    THEME_KEYS.forEach(k => { document.getElementById(THEME_PICKERS[k]).value = theme[k]; });
}

function hexToRgba(hex, alpha) {
    let c = hex.replace('#', '');
    if (c.length === 3) c = c.split('').map(x => x + x).join('');
    const num = parseInt(c, 16);
    return `rgba(${(num >> 16) & 255}, ${(num >> 8) & 255}, ${num & 255}, ${alpha})`;
}

function openSettingsModal() {
    document.getElementById('settings-modal').style.display = 'flex';
}

function closeSettingsModal() {
    document.getElementById('settings-modal').style.display = 'none';
}

// --- Printer, Reordering & Cycle Logic ---

async function loadPrinters() {
    const res = await fetch('/api/printers');
    let printers = await res.json();
    
    // Apply custom order from localStorage if available
    const savedOrder = JSON.parse(localStorage.getItem('moonitor-printer-order') || '[]');
    if (savedOrder.length > 0) {
        printers.sort((a, b) => {
            const indexA = savedOrder.indexOf(a.ip);
            const indexB = savedOrder.indexOf(b.ip);
            if (indexA === -1 && indexB === -1) return 0;
            if (indexA === -1) return 1;
            if (indexB === -1) return -1;
            return indexA - indexB;
        });
    }

    cachedPrinters = printers;
    
    const totalScreens = Math.max(1, Math.ceil(cachedPrinters.length / PRINTERS_PER_SCREEN));
    if (currentScreen >= totalScreens) {
        currentScreen = totalScreens - 1;
    }

    renderPrinters();
}

function shiftPrinterOrder(direction) {
    const ip = document.getElementById('edit-old-ip').value;
    const currentIndex = cachedPrinters.findIndex(p => p.ip === ip);
    if (currentIndex === -1) return;

    const newIndex = currentIndex + direction;
    if (newIndex < 0 || newIndex >= cachedPrinters.length) return; // Out of bounds

    // Swap positions in cachedPrinters array
    const temp = cachedPrinters[currentIndex];
    cachedPrinters[currentIndex] = cachedPrinters[newIndex];
    cachedPrinters[newIndex] = temp;

    // Save new order array to localStorage
    const newOrder = cachedPrinters.map(p => p.ip);
    localStorage.setItem('moonitor-printer-order', JSON.stringify(newOrder));

    renderPrinters();
}

function nextScreen() {
    const totalScreens = Math.ceil(cachedPrinters.length / PRINTERS_PER_SCREEN);
    if (totalScreens > 1) {
        currentScreen = (currentScreen + 1) % totalScreens;
        renderPrinters();
    }
}

function toggleHighlight(ip) {
    if (isCycling) {
        stopCycleMode();
    }
    highlightedIp = (highlightedIp === ip) ? null : ip;
    renderPrinters();
}

function toggleCycleMode() {
    if (cachedPrinters.length === 0) {
        alert("No printers available to cycle.");
        return;
    }

    isCycling = !isCycling;

    if (isCycling) {
        if (!highlightedIp) {
            highlightedIp = cachedPrinters[0].ip;
        }
        cycleSecondsRemaining = loadCycleIntervalSetting();
        updateCycleButtonText();

        if (cycleIntervalId) clearInterval(cycleIntervalId);
        cycleIntervalId = setInterval(() => {
            if (isHoveredOrActive) return;

            cycleSecondsRemaining--;
            if (cycleSecondsRemaining <= 0) {
                cycleSecondsRemaining = loadCycleIntervalSetting();
                moveToNextPrinterInCycle();
            }
            updateCycleButtonText();
        }, 1000);

        renderPrinters();
    } else {
        stopCycleMode();
        renderPrinters();
    }
}

function stopCycleMode() {
    isCycling = false;
    if (cycleIntervalId) {
        clearInterval(cycleIntervalId);
        cycleIntervalId = null;
    }
    const btn = document.getElementById('cycle-btn');
    if (btn) btn.innerHTML = 'CYCLE ⚪';
}

function updateCycleButtonText() {
    const btn = document.getElementById('cycle-btn');
    if (!btn) return;
    if (isCycling) {
        btn.innerHTML = `CYCLE 🟢 ${cycleSecondsRemaining}`;
    } else {
        btn.innerHTML = 'CYCLE ⚪';
    }
}

function moveToNextPrinterInCycle() {
    if (cachedPrinters.length === 0) return;
    const currentIndex = cachedPrinters.findIndex(p => p.ip === highlightedIp);
    const nextIndex = (currentIndex + 1) % cachedPrinters.length;
    highlightedIp = cachedPrinters[nextIndex].ip;
    renderPrinters();
}

// The camera field is only needed for Prusa printers
function updateManualType() {
    const isPrusa = document.getElementById('manual-type').value === 'prusa';
    document.getElementById('manual-camera').hidden = !isPrusa;
}

async function addManualPrinter() {
    const name = document.getElementById('manual-name').value.trim();
    const ip = document.getElementById('manual-ip').value.trim();
    if (!ip) return alert("Please enter an IP address.");

    const type = document.getElementById('manual-type').value;
    const cameraAddress = document.getElementById('manual-camera').value.trim();
    if (type === 'prusa' && !cameraAddress) return alert("Please enter the camera's IP address. It is not the same as the printer's.");

    // The server fills in the hostname when the name is empty, and defaults for the rest
    const printer = type === 'prusa' ? { type, name, ip, cameraAddress } : { name, ip };
    if (!await saveToServer('/api/printers', 'POST', printer)) return;

    document.getElementById('manual-name').value = '';
    document.getElementById('manual-ip').value = '';
    document.getElementById('manual-camera').value = '';
    loadPrinters();
}

async function scanNetwork() {
    const scanBtn = document.getElementById('scan-btn');
    const scanResultsDiv = document.getElementById('scan-results');
    const scanList = document.getElementById('scan-list');
    const statusText = document.getElementById('scan-status-text');
    const searchlight = document.getElementById('searchlight');
    
    scanBtn.disabled = true;
    scanResultsDiv.style.display = 'none';
    searchlight.style.display = 'block';
    statusText.innerHTML = '<span class="pulse-dot"></span> Scouting local subnets for Moonraker endpoints...';
    
    try {
        const res = await fetch('/api/printers/scan');
        foundDiscoveredPrinters = await res.json();
        
        scanList.innerHTML = '';
        
        if (foundDiscoveredPrinters.length === 0) {
            statusText.innerHTML = '<span>No new printers found on network.</span>';
            setTimeout(() => { statusText.innerHTML = ''; }, 4000);
        } else {
            statusText.innerHTML = `<span>Found ${foundDiscoveredPrinters.length} printer(s). Select the ones you want to add:</span>`;
            
            foundDiscoveredPrinters.forEach((p, index) => {
                const item = document.createElement('div');
                item.className = 'scan-list-item';
                item.innerHTML = `
                    <label>
                        <input type="checkbox" id="scan-item-${index}" value="${index}" checked>
                        <span><strong>${escapeHtml(p.name)}</strong> <span class="muted">(${escapeHtml(p.ip)})</span></span>
                    </label>
                `;
                scanList.appendChild(item);
            });
            
            scanResultsDiv.style.display = 'flex';
        }
    } catch (e) {
        statusText.innerHTML = '<span class="scan-error">Scan failed to reach backend server.</span>';
    } finally {
        scanBtn.disabled = false;
        searchlight.style.display = 'none';
    }
}

async function addSelectedPrinters() {
    const checkboxes = document.querySelectorAll('#scan-list input[type="checkbox"]:checked');
    if (checkboxes.length === 0) {
        alert("Please select at least one printer to add.");
        return;
    }

    for (const cb of checkboxes) {
        const printer = foundDiscoveredPrinters[cb.value];
        if (printer) {
            await saveToServer('/api/printers', 'POST', { name: printer.name, ip: printer.ip, port: printer.port });
        }
    }

    document.getElementById('scan-results').style.display = 'none';
    document.getElementById('scan-status-text').innerHTML = '';
    loadPrinters();
}

async function removePrinter(ip) {
    if (!confirm(`Are you sure you want to remove the printer at ${ip}?`)) {
        return;
    }

    if (sockets[ip]) {
        sockets[ip].close();
        delete sockets[ip];
    }
    forgetCameraUrl(ip);
    removePrusaCamera(ip);
    await fetch(`/api/printers/${ip}`, { method: 'DELETE' });
    
    // Clean up order array in localStorage
    let savedOrder = JSON.parse(localStorage.getItem('moonitor-printer-order') || '[]');
    savedOrder = savedOrder.filter(itemIp => itemIp !== ip);
    localStorage.setItem('moonitor-printer-order', JSON.stringify(savedOrder));

    loadPrinters();
}

async function openEditModal(ip) {
    const res = await fetch('/api/printers');
    const printers = await res.json();
    const printer = printers.find(p => p.ip === ip);
    if (!printer) return;

    document.getElementById('edit-old-ip').value = printer.ip;
    document.getElementById('edit-name').value = printer.name;
    document.getElementById('edit-ip').value = printer.ip;
    const isPrusa = printer.type === 'prusa';
    document.querySelectorAll('#edit-modal [data-type]').forEach(el => {
        el.hidden = el.dataset.type !== (isPrusa ? 'prusa' : 'klipper');
    });
    document.getElementById('edit-camera-address').value = printer.cameraAddress || '';
    document.getElementById('edit-port').value = printer.port || 7125;
    document.getElementById('edit-webcam-port').value = printer.webcamPort || 8080;
    document.getElementById('edit-webcam-path').value = printer.webcamPath || '/webcam/?action=stream';
    document.getElementById('edit-camera-enabled').checked = printer.cameraEnabled !== false;
    document.getElementById('edit-rotation').value = printer.rotation || 0;
    document.getElementById('edit-mirror').checked = printer.mirror || false;

    document.getElementById('edit-modal').style.display = 'flex';
}

function closeEditModal() {
    document.getElementById('edit-modal').style.display = 'none';
}

async function savePrinterEdit() {
    const oldIp = document.getElementById('edit-old-ip').value;
    const name = document.getElementById('edit-name').value.trim();
    const ip = document.getElementById('edit-ip').value.trim();
    const port = document.getElementById('edit-port').value.trim() || 7125;
    const webcamPort = document.getElementById('edit-webcam-port').value.trim() || 8080;
    const webcamPath = document.getElementById('edit-webcam-path').value.trim();
    const cameraEnabled = document.getElementById('edit-camera-enabled').checked;
    const rotation = parseInt(document.getElementById('edit-rotation').value);
    const mirror = document.getElementById('edit-mirror').checked;

    if (!ip) {
        alert("IP address cannot be empty.");
        return;
    }

    const isPrusa = findPrinter(oldIp)?.type === 'prusa';
    const cameraAddress = document.getElementById('edit-camera-address').value.trim();
    const changes = { name, ip, cameraEnabled, rotation, mirror,
        ...(isPrusa ? { cameraAddress } : { port, webcamPort, webcamPath }) };
    if (!await saveToServer(`/api/printers/${oldIp}`, 'PUT', changes)) return;

    // Reconnect with the new settings
    if (sockets[oldIp]) {
        sockets[oldIp].close();
        delete sockets[oldIp];
    }
    forgetCameraUrl(oldIp);
    removePrusaCamera(oldIp);

    // Update IP in order array if IP changed
    if (oldIp !== ip) {
        let savedOrder = JSON.parse(localStorage.getItem('moonitor-printer-order') || '[]');
        savedOrder = savedOrder.map(itemIp => itemIp === oldIp ? ip : itemIp);
        localStorage.setItem('moonitor-printer-order', JSON.stringify(savedOrder));
    }

    closeEditModal();
    loadPrinters();
}

async function fetchMacros(ip) {
    const selectEl = document.getElementById(`macro-select-${ip}`);
    const printer = findPrinter(ip);
    if (!printer || !selectEl || selectEl.options.length > 1) return;

    try {
        const res = await fetch(moonrakerUrl(printer, '/printer/objects/list'));
        if (!res.ok) return;
        const data = await res.json();
        
        const objects = data?.result?.objects || [];
        const macros = objects
            .filter(obj => obj.startsWith('gcode_macro '))
            .map(obj => obj.replace('gcode_macro ', ''))
            .filter(name => !name.startsWith('_'))
            .sort();

        selectEl.innerHTML = '<option value="">Select Macro...</option>';
        macros.forEach(macro => {
            const opt = document.createElement('option');
            opt.value = macro;
            opt.textContent = macro;
            selectEl.appendChild(opt);
        });
    } catch (e) {
        console.error(`Failed to fetch macros for ${ip}:`, e);
    }
}

function toggleOverlay(element, ip) {
    if (window.matchMedia('(hover: hover)').matches) return;
    
    const card = element.closest('.card');
    const isActive = card.classList.contains('touch-active');
    
    document.querySelectorAll('.card.touch-active').forEach(c => c.classList.remove('touch-active'));
    
    if (!isActive) {
        card.classList.add('touch-active');
        fetchMacros(ip);
    }
}

function createPrinterCard(printer) {
    const card = document.createElement('div');
    card.className = 'card';
    if (printer.ip === highlightedIp) {
        card.classList.add('highlighted-card');
    }

    card.addEventListener('mouseenter', () => { if (isCycling) isHoveredOrActive = true; });
    card.addEventListener('mouseleave', () => { if (isCycling) isHoveredOrActive = false; });
    
    const isCamEnabled = printer.cameraEnabled !== false;
    const rotation = printer.rotation || 0;
    const mirror = printer.mirror ? -1 : 1;
    
    let transformStr = `rotate(${rotation}deg) scaleX(${mirror})`;
    if (rotation === 90 || rotation === 270) {
        transformStr = `rotate(${rotation}deg) scale(${mirror * 0.5625}, 1.7778)`;
    }

    const safeIp = printer.ip;
    const isHighlighted = (printer.ip === highlightedIp);

    if (printer.type === 'prusa') {
        fillPrusaCard(card, printer, transformStr, isHighlighted);
        return card;
    }

    card.innerHTML = `<div class="card-body">
        ${isCamEnabled ? `<img class="webcam-feed" style="transform: ${transformStr};" alt="" onclick="toggleOverlay(this, '${safeIp}')">
        <div class="camera-status" onclick="toggleOverlay(this, '${safeIp}')">Connecting camera…</div>` : `<div class="camera-disabled-placeholder" onclick="toggleOverlay(this, '${safeIp}')">Camera Disabled</div>`}

        <div class="card-progress-track" id="progress-track-${printer.ip}">
            <div class="card-progress-fill" id="progress-fill-${printer.ip}"></div>
        </div>

        <div class="card-top-bar">
            <h3>${escapeHtml(printer.name)}</h3>
            <div class="card-actions">
                <span class="status-badge" id="status-${printer.ip}">CONNECTING...</span>
                <button class="icon-btn" onclick="toggleHighlight('${safeIp}')" title="${isHighlighted ? 'Exit Highlight' : 'Highlight Printer'}">${isHighlighted ? '⭐' : '🔍'}</button>
                <a href="http://${printer.ip}" target="_blank" class="icon-btn" title="Open Klipper Interface">🔗</a>
                <button class="icon-btn" onclick="openEditModal('${safeIp}')" title="Edit Printer">⚙️</button>
                <button class="icon-btn remove-btn" onclick="removePrinter('${printer.ip}')" title="Remove Printer">✕</button>
            </div>
        </div>

        <div class="card-overlay" onmouseenter="fetchMacros('${printer.ip}')">
            <div class="controls-row">
                <button onclick="sendCommand('${printer.ip}', 'printer.print.pause')">Pause</button>
                <button onclick="sendCommand('${printer.ip}', 'printer.print.resume')">Resume</button>
                <button class="danger" onclick="cancelPrint('${printer.ip}')">Cancel</button>
            </div>

            <div class="controls-row">
                <button onclick="sendGcode('${printer.ip}', 'G28')">Home All</button>
                <button onclick="sendGcode('${printer.ip}', 'G28 X Y')">Home X/Y</button>
                <button onclick="sendGcode('${printer.ip}', 'G28 Z')">Home Z</button>
                <button class="danger" onclick="motorsOff('${printer.ip}')">Motors Off</button>
            </div>
            
            <div class="controls-row">
                <span class="controls-label">Z-Offset:</span>
                <button onclick="sendGcode('${printer.ip}', 'SET_GCODE_OFFSET Z_ADJUST=0.01 MOVE=1')">+0.01</button>
                <button onclick="sendGcode('${printer.ip}', 'SET_GCODE_OFFSET Z_ADJUST=-0.01 MOVE=1')">-0.01</button>
                <button onclick="sendGcode('${printer.ip}', 'SET_GCODE_OFFSET Z_ADJUST=0.05 MOVE=1')">+0.05</button>
                <button onclick="sendGcode('${printer.ip}', 'SET_GCODE_OFFSET Z_ADJUST=-0.05 MOVE=1')">-0.05</button>
            </div>

            <div class="controls-row">
                <input type="number" id="hotend-${printer.ip}" placeholder="Hotend Target">
                <button onclick="setTemp('${printer.ip}', 'extruder', 'hotend-${printer.ip}')">Set Hotend</button>
            </div>
            
            <div class="controls-row">
                <input type="number" id="bed-${printer.ip}" placeholder="Bed Target">
                <button onclick="setTemp('${printer.ip}', 'heater_bed', 'bed-${printer.ip}')">Set Bed</button>
            </div>

            <div class="controls-row">
                <select id="macro-select-${printer.ip}">
                    <option value="">Select Macro...</option>
                </select>
                <button onclick="runSelectedMacro('${printer.ip}')">Run</button>
            </div>
            
            <div class="temp-footer">
                <span>Hotend: <strong id="hotend-read-${printer.ip}">0.0</strong>°C</span>
                <span>Bed: <strong id="bed-read-${printer.ip}">0.0</strong>°C</span>
            </div>
        </div>
    </div>`;

    const camImg = card.querySelector('.webcam-feed');
    if (camImg) startCamera(camImg, card.querySelector('.camera-status'), printer);

    connectWebSocket(printer);
    return card;
}

// --- Prusa printers (camera only) ---
// Their camera speaks RTSP, so the video comes through the server's optional bridge.

function fillPrusaCard(card, printer, transformStr, isHighlighted) {
    const { ip } = printer;
    card.innerHTML = `<div class="card-body">
        <div class="${printer.cameraEnabled !== false ? 'camera-status' : 'camera-disabled-placeholder'}">${printer.cameraEnabled !== false ? 'Connecting camera…' : 'Camera Disabled'}</div>
        <div class="card-top-bar">
            <h3>${escapeHtml(printer.name)}</h3>
            <div class="card-actions">
                <span class="status-badge">PRUSA</span>
                <button class="icon-btn" onclick="toggleHighlight('${ip}')" title="${isHighlighted ? 'Exit Highlight' : 'Highlight Printer'}">${isHighlighted ? '⭐' : '🔍'}</button>
                <a href="http://${ip}" target="_blank" class="icon-btn" title="Open PrusaLink">🔗</a>
                <button class="icon-btn" onclick="openEditModal('${ip}')" title="Edit Printer">⚙️</button>
                <button class="icon-btn remove-btn" onclick="removePrinter('${ip}')" title="Remove Printer">✕</button>
            </div>
        </div>
    </div>`;
    if (printer.cameraEnabled !== false) startPrusaCamera(card, printer, transformStr);
}

// printer ip -> player. Redrawn cards take over the running player, so the video carries on.
const prusaPlayers = {};

const PRUSA_CAMERA_TEXT = {
    offline: 'Camera offline · retrying…',
    unsupported: 'This browser cannot play the camera\'s video format'
};

async function startPrusaCamera(card, printer, transformStr) {
    const statusEl = card.querySelector('.camera-status');
    const badge = card.querySelector('.status-badge');
    const show = (state) => {
        const live = state === 'live';
        statusEl.hidden = live;
        if (!live) statusEl.textContent = PRUSA_CAMERA_TEXT[state] || state;
        badge.textContent = live ? 'LIVE' : 'OFFLINE';
        badge.style.background = live ? 'var(--success)' : 'var(--offline)';
    };

    if (!printer.cameraAddress) return show('Add the camera address in the printer settings');

    let player = prusaPlayers[printer.ip];
    if (!player) {
        try {
            const res = await fetch('/api/camera-bridge');
            const bridge = await res.json();
            if (!bridge.installed) return show('Camera bridge not installed · see the README');
            await import('/prusa-camera.js'); // only loaded when there is a Prusa to show
        } catch (e) {
            show('offline');
            setTimeout(() => { if (card.isConnected) startPrusaCamera(card, printer, transformStr); }, CAM_RETRY_DELAY);
            return;
        }
        if (!card.isConnected) return; // redrawn meanwhile; the new card starts its own
        player = prusaPlayers[printer.ip] ??= document.createElement('prusa-camera');
        player.className = 'webcam-video';
    }

    player.onStatus = show;
    player.style.transform = transformStr;
    statusEl.before(player);
    if (!player.wsURL) player.src = `/api/camera/${printer.ip}/ws`;
}

function removePrusaCamera(ip) {
    prusaPlayers[ip]?.destroy();
    delete prusaPlayers[ip];
}

// --- Camera streams ---
// Each printer's camera is tried at its configured port first, then at the standard
// /webcam path on port 80. An address that does not deliver a frame in time is skipped
// (a firewalled port can otherwise hang for 20+ seconds), the working address is
// remembered so re-renders connect straight away, and failed streams are retried.

const CAM_CONNECT_TIMEOUT = 5000;   // ms to wait for a first frame before trying the next address
const CAM_RETRY_DELAY = 10000;      // ms between retries once every address has failed
// printer ip -> camera URL that last delivered frames; saved so page reloads skip dead ports too
const workingCamUrls = JSON.parse(localStorage.getItem('moonitor-camera-urls') || '{}');
const saveWorkingCamUrls = () => localStorage.setItem('moonitor-camera-urls', JSON.stringify(workingCamUrls));

function forgetCameraUrl(ip) {
    delete workingCamUrls[ip];
    saveWorkingCamUrls();
}

function cameraCandidates(printer) {
    const path = printer.webcamPath || '/webcam/?action=stream';
    const urls = [
        `http://${printer.ip}:${printer.webcamPort || 8080}${path}`,
        `http://${printer.ip}/webcam/?action=stream`
    ];
    const known = workingCamUrls[printer.ip];
    return [...new Set(known ? [known, ...urls] : urls)];
}

function startCamera(img, statusEl, printer) {
    const candidates = cameraCandidates(printer);
    let index = 0;
    let poll = null;
    let timer = null;

    const clearTimers = () => { clearInterval(poll); clearTimeout(timer); };
    // Cards are built before they are attached, so "live" means "not stopped by stopCameras"
    const isLive = () => !img.dataset.stopped;
    const showStatus = (text) => {
        img.style.visibility = 'hidden';
        if (statusEl) { statusEl.textContent = text; statusEl.hidden = false; }
    };

    const tryNext = () => {
        clearTimers();
        img.onerror = null;
        if (!isLive()) return;

        if (index >= candidates.length) {
            if (workingCamUrls[printer.ip]) { delete workingCamUrls[printer.ip]; saveWorkingCamUrls(); }
            img.src = BLANK_IMAGE;
            showStatus('Camera offline · retrying…');
            timer = setTimeout(() => restartCamera(img, statusEl, printer), CAM_RETRY_DELAY);
            return;
        }

        const url = candidates[index++];
        img.onerror = tryNext;
        // An MJPEG stream never finishes loading, so success = the first frame has a size
        poll = setInterval(() => {
            if (!isLive()) return clearTimers();
            if (img.naturalWidth > 0) {
                clearTimers();
                if (workingCamUrls[printer.ip] !== url) { workingCamUrls[printer.ip] = url; saveWorkingCamUrls(); }
                img.style.visibility = '';
                if (statusEl) statusEl.hidden = true;
                // If a live stream drops later, start over (the working address is tried first)
                img.onerror = () => {
                    showStatus('Camera reconnecting…');
                    timer = setTimeout(() => restartCamera(img, statusEl, printer), 2000);
                };
            }
        }, 250);
        // Only skip ahead while there is another address to try; the last one gets as long as
        // it needs (a slow camera is better than none) and still fails over on a real error
        if (index < candidates.length) timer = setTimeout(tryNext, CAM_CONNECT_TIMEOUT);
        img.src = url;
    };

    showStatus('Connecting camera…');
    tryNext();
}

// Starts over on a fresh <img>: an element that showed frames keeps the old frame's size,
// which would make the next attempt look successful before any new frame arrived.
function restartCamera(img, statusEl, printer) {
    if (img.dataset.stopped) return;
    const fresh = img.cloneNode(false);
    fresh.removeAttribute('src');
    fresh.onerror = null;
    stopCamera(img);
    img.replaceWith(fresh);
    startCamera(fresh, statusEl, printer);
}

// Pointing the image at an empty data URL aborts the open stream request
const BLANK_IMAGE = 'data:,';

function stopCamera(img) {
    img.dataset.stopped = '1';
    img.onerror = null;
    img.src = BLANK_IMAGE;
}

// Close camera streams before cards are thrown away. Many printer cameras serve only
// one viewer at a time, so a stream left open by an old card can block the new one.
function stopCameras(container) {
    container.querySelectorAll('.webcam-feed').forEach(stopCamera);
}

function renderPrinters() {
    const grid = document.getElementById('printer-grid');
    grid.className = 'grid';
    stopCameras(grid);
    grid.innerHTML = '';

    const arrowBtn = document.getElementById('screen-arrow-btn');

    const highlightedPrinter = cachedPrinters.find(p => p.ip === highlightedIp);

    if (highlightedPrinter) {
        grid.classList.add('has-focus');
        arrowBtn.style.display = 'none';

        grid.appendChild(createPrinterCard(highlightedPrinter));

        const otherPrinters = cachedPrinters.filter(p => p.ip !== highlightedIp);
        if (otherPrinters.length > 0) {
            const strip = document.createElement('div');
            strip.className = 'focus-bottom-strip';
            otherPrinters.forEach(printer => {
                strip.appendChild(createPrinterCard(printer));
            });
            grid.appendChild(strip);
        }
        return;
    }

    const totalScreens = Math.ceil(cachedPrinters.length / PRINTERS_PER_SCREEN);

    if (totalScreens > 1) {
        arrowBtn.style.display = 'flex';
        arrowBtn.title = `Switch Screen (${currentScreen + 1}/${totalScreens})`;
    } else {
        arrowBtn.style.display = 'none';
        currentScreen = 0;
    }

    const startIndex = currentScreen * PRINTERS_PER_SCREEN;
    const pagePrinters = cachedPrinters.slice(startIndex, startIndex + PRINTERS_PER_SCREEN);

    const count = pagePrinters.length;
    if (count === 1) grid.classList.add('layout-1');
    else if (count === 2) grid.classList.add('layout-2');
    else if (count <= 4) grid.classList.add('layout-3-4');
    else if (count <= 6) grid.classList.add('layout-5-6');
    else grid.classList.add('layout-7-9');

    pagePrinters.forEach(printer => {
        grid.appendChild(createPrinterCard(printer));
    });
}

async function checkCorsStatus(printer) {
    const url = moonrakerUrl(printer, '/printer/info');
    try {
        await fetch(url);
        return false; 
    } catch (e) {
        try {
            await fetch(url, { mode: 'no-cors' });
            return true; 
        } catch (pingErr) {
            return false; 
        }
    }
}

const STATUS_OBJECTS = { print_stats: null, extruder: null, heater_bed: null, virtual_sdcard: null };

function requestStatus(ws) {
    ws.send(JSON.stringify({ jsonrpc: "2.0", method: "printer.objects.query", params: { objects: STATUS_OBJECTS }, id: 1 }));
}

function connectWebSocket(printer) {
    // Redrawing the cards keeps a working connection and only asks it for fresh values
    const existing = sockets[printer.ip];
    if (existing && existing.readyState === WebSocket.OPEN) return requestStatus(existing);
    if (existing && existing.readyState === WebSocket.CONNECTING) return;

    const ws = new WebSocket(`ws://${printer.ip}:${printer.port || 7125}/websocket`);
    sockets[printer.ip] = ws;
    // False once this socket has been replaced or its printer removed
    const isCurrent = () => sockets[printer.ip] === ws;

    ws.onopen = () => {
        const statusEl = document.getElementById(`status-${printer.ip}`);
        if(statusEl && (statusEl.textContent === "CHECKING..." || statusEl.textContent === "OFFLINE" || statusEl.textContent === "CORS BLOCKED")) {
            statusEl.textContent = "CONNECTED";
            statusEl.style.background = "var(--success)";
        }
        
        requestStatus(ws);

        ws.send(JSON.stringify({
            jsonrpc: "2.0",
            method: "printer.objects.subscribe",
            params: { objects: STATUS_OBJECTS },
            id: 2
        }));
    };

    ws.onmessage = (event) => {
        if (!isCurrent()) return;
        const data = JSON.parse(event.data);
        if (data.result && data.result.status) updatePrinterUI(printer.ip, data.result.status);
        if (data.method === "notify_status_update") updatePrinterUI(printer.ip, data.params[0]);
    };

    ws.onclose = async () => {
        if (!isCurrent()) return;
        let statusEl = document.getElementById(`status-${printer.ip}`);
        if (statusEl) {
            statusEl.textContent = "CHECKING...";
            statusEl.style.background = "var(--offline)";
            const isCorsBlocked = await checkCorsStatus(printer);
            // The cards may have been redrawn, or a new connection made, during the check
            if (!isCurrent()) return;
            statusEl = document.getElementById(`status-${printer.ip}`);
            if (!statusEl) return;

            if (isCorsBlocked) {
                statusEl.textContent = "CORS BLOCKED";
                statusEl.style.background = "var(--danger)";
            } else {
                statusEl.textContent = "OFFLINE";
                statusEl.style.background = "var(--offline)";
            }
        }
        
        const track = document.getElementById(`progress-track-${printer.ip}`);
        if (track) track.style.display = 'none';

        setTimeout(() => {
            if (isCurrent() && document.getElementById(`status-${printer.ip}`)) connectWebSocket(printer);
        }, 5000);
    };
}

function updatePrinterUI(ip, status) {
    if (!document.getElementById(`status-${ip}`)) return; // its card is on another screen
    if (status.print_stats && status.print_stats.state) {
        const newState = status.print_stats.state.toUpperCase();
        debouncePrinterStatus(ip, newState);
    }
    if (status.virtual_sdcard && status.virtual_sdcard.progress !== undefined) {
        const progressPct = (status.virtual_sdcard.progress * 100).toFixed(1);
        const fill = document.getElementById(`progress-fill-${ip}`);
        const track = document.getElementById(`progress-track-${ip}`);
        const statusEl = document.getElementById(`status-${ip}`);

        if (fill) fill.style.width = `${progressPct}%`;
        
        if (track && statusEl) {
            if (statusEl.textContent.includes("PRINTING")) {
                track.style.display = 'block';
                statusEl.textContent = `PRINTING (${progressPct}%)`;
            } else {
                track.style.display = 'none';
            }
        }
    }
    if (status.extruder && status.extruder.temperature !== undefined) {
        document.getElementById(`hotend-read-${ip}`).textContent = status.extruder.temperature.toFixed(1);
    }
    if (status.heater_bed && status.heater_bed.temperature !== undefined) {
        document.getElementById(`bed-read-${ip}`).textContent = status.heater_bed.temperature.toFixed(1);
    }
}

function debouncePrinterStatus(ip, newState) {
    const statusEl = document.getElementById(`status-${ip}`);
    if (!statusEl) return;

    const currentText = statusEl.textContent.split(' ')[0];
    const initialPlaceholders = ["CONNECTING...", "CONNECTED", "OFFLINE", "CHECKING...", "CORS BLOCKED"];

    if (initialPlaceholders.includes(statusEl.textContent) || currentText === newState) {
        if (currentText !== newState) {
            statusEl.textContent = newState;
            statusEl.style.background = "var(--success)";
        }
        if (printerStatusTimeouts[ip]) {
            clearTimeout(printerStatusTimeouts[ip].timer);
            delete printerStatusTimeouts[ip];
        }
        return;
    }

    if (printerStatusTimeouts[ip] && printerStatusTimeouts[ip].targetState === newState) {
        return;
    }

    if (printerStatusTimeouts[ip]) {
        clearTimeout(printerStatusTimeouts[ip].timer);
    }

    // 30 seconds stability delay
    const STABILITY_DELAY = 30000; 

    const timer = setTimeout(() => {
        const el = document.getElementById(`status-${ip}`);
        if (el) {
            el.textContent = newState;
            el.style.background = "var(--success)";
        }
        delete printerStatusTimeouts[ip];
    }, STABILITY_DELAY);

    printerStatusTimeouts[ip] = { targetState: newState, timer: timer };
}

function sendCommand(ip, method, params = {}) {
    const ws = sockets[ip];
    if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ jsonrpc: "2.0", method: method, params: params, id: Date.now() }))
    } else {
        alert("Printer is not connected. Check CORS settings or network.");
    }
}

function cancelPrint(ip) {
    const name = findPrinter(ip)?.name || ip;
    if (confirm(`Cancel the print on ${name}?`)) sendCommand(ip, 'printer.print.cancel');
}

function motorsOff(ip) {
    const name = findPrinter(ip)?.name || ip;
    if (confirm(`Turn off the motors on ${name}? This ruins a print in progress.`)) sendGcode(ip, 'M84');
}

function sendGcode(ip, script) {
    sendCommand(ip, "printer.gcode.script", { script: script });
}

function setTemp(ip, heater, inputId) {
    const temp = document.getElementById(inputId).value;
    if (temp === "") return;
    sendGcode(ip, `SET_HEATER_TEMPERATURE HEATER=${heater} TARGET=${temp}`);
}

function runSelectedMacro(ip) {
    const selectEl = document.getElementById(`macro-select-${ip}`);
    const macro = selectEl.value;
    if (macro) {
        sendGcode(ip, macro);
    } else {
        alert("Please select a macro from the dropdown first.");
    }
}