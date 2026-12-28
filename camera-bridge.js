// Optional camera bridge for Prusa printers.
//
// Prusa's Buddy3D camera only offers RTSP, which browsers cannot play. When go2rtc is
// installed (see install-prusa.sh), Moonitor runs it in the background and passes the video
// on to the browser. Nothing starts unless a Prusa printer with a camera has been added.
//
// go2rtc's web API can run commands, so it only listens on localhost with a single endpoint
// enabled, and browsers can only reach the cameras saved in Moonitor.

const { spawn } = require('child_process');
const fs = require('fs');
const http = require('http');
const net = require('net');
const path = require('path');

const BINARY = process.env.GO2RTC_PATH
    || path.join(__dirname, 'bin', process.platform === 'win32' ? 'go2rtc.exe' : 'go2rtc');
const RESTART_DELAY = 5000;

let child = null;
let port = 0;
let activeConfig = '';      // streams the running (or starting) go2rtc was given
let restartTimer = null;
let lastPrinters = [];

const isInstalled = () => fs.existsSync(BINARY);
const hasCamera = (p) => p.type === 'prusa' && p.cameraAddress && p.cameraEnabled !== false;

function streamsFor(printers) {
    const streams = {};
    printers.filter(hasCamera).forEach(p => {
        // Video only: the dashboard is always muted
        streams[p.ip] = `rtsp://${p.cameraAddress}#media=video#backchannel=0`;
    });
    return streams;
}

function freePort() {
    return new Promise((resolve, reject) => {
        const probe = net.createServer();
        probe.once('error', reject);
        probe.listen(0, '127.0.0.1', () => {
            const { port } = probe.address();
            probe.close(() => resolve(port));
        });
    });
}

function stop() {
    clearTimeout(restartTimer);
    restartTimer = null;
    activeConfig = '';
    if (child) {
        const old = child;
        child = null;
        old.kill();
    }
}

// Starts, restarts or stops go2rtc so it matches the saved printers
async function sync(printers) {
    lastPrinters = printers;
    const streams = streamsFor(printers);
    const wanted = JSON.stringify(streams);

    if (Object.keys(streams).length === 0 || !isInstalled()) return stop();
    if (wanted === activeConfig) return;

    stop();
    activeConfig = wanted;
    let newPort;
    try {
        newPort = await freePort();
    } catch (e) {
        console.error('Camera bridge: no free port:', e.message);
        activeConfig = '';
        return;
    }
    if (activeConfig !== wanted || child) return; // changed again while waiting
    port = newPort;

    const config = {
        app: { modules: ['api', 'ws', 'rtsp', 'mp4'] },
        api: { listen: `127.0.0.1:${port}`, allow_paths: ['/api/ws'] },
        rtsp: { listen: '' },
        log: { level: 'warn' },
        streams
    };
    const proc = spawn(BINARY, ['-config', JSON.stringify(config)], { stdio: ['ignore', 'inherit', 'inherit'], windowsHide: true });
    child = proc;

    const onEnd = (reason) => {
        if (child !== proc) return; // stopped on purpose
        child = null;
        activeConfig = '';
        console.error(`Camera bridge stopped (${reason}), restarting in ${RESTART_DELAY / 1000} s`);
        clearTimeout(restartTimer);
        restartTimer = setTimeout(() => sync(lastPrinters), RESTART_DELAY);
    };
    proc.on('error', (e) => onEnd(e.message));
    proc.on('exit', (code, signal) => onEnd(signal || `code ${code}`));
}

function refuse(socket, status) {
    socket.end(`HTTP/1.1 ${status} ${http.STATUS_CODES[status]}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

// Passes a browser's WebSocket for /api/camera/<printer ip>/ws on to go2rtc
function handleUpgrade(req, socket, head) {
    socket.on('error', () => socket.destroy());

    const match = /^\/api\/camera\/([^/?]+)\/ws$/.exec(req.url);
    const printer = match && lastPrinters.find(p => p.ip === match[1] && hasCamera(p));
    if (!printer) return refuse(socket, 404);

    // Other websites must not be able to open the cameras through a visitor's browser
    if (req.headers.origin) {
        let originHost = '';
        try { originHost = new URL(req.headers.origin).host; } catch (e) { /* refused below */ }
        if (originHost !== req.headers.host) return refuse(socket, 403);
    }
    if (!child) return refuse(socket, 503);

    const headers = { ...req.headers, host: `127.0.0.1:${port}` };
    delete headers.origin;

    const connect = (triesLeft) => {
        if (socket.destroyed) return;
        const upstream = http.request({
            host: '127.0.0.1', port, headers,
            path: `/api/ws?src=${encodeURIComponent(printer.ip)}`
        });
        const abort = () => upstream.destroy();
        socket.once('close', abort);

        upstream.on('upgrade', (res, upSocket, upHead) => {
            const lines = [`HTTP/1.1 101 ${res.statusMessage}`];
            for (let i = 0; i < res.rawHeaders.length; i += 2) lines.push(`${res.rawHeaders[i]}: ${res.rawHeaders[i + 1]}`);
            socket.write(lines.join('\r\n') + '\r\n\r\n');
            if (upHead.length) socket.write(upHead);
            if (head.length) upSocket.write(head);
            upSocket.setNoDelay(true);
            socket.setNoDelay(true);
            upSocket.on('error', () => socket.destroy());
            upSocket.on('close', () => socket.destroy());
            socket.on('close', () => upSocket.destroy());
            upSocket.pipe(socket).pipe(upSocket);
        });
        upstream.on('response', (res) => { res.resume(); refuse(socket, 502); });
        upstream.on('error', (e) => {
            socket.removeListener('close', abort);
            // go2rtc needs a moment before it listens
            if (e.code === 'ECONNREFUSED' && triesLeft > 0) return setTimeout(() => connect(triesLeft - 1), 200);
            if (!socket.destroyed) refuse(socket, 502);
        });
        upstream.end();
    };
    connect(15);
}

// Do not leave go2rtc running when Moonitor stops
process.on('exit', stop);
['SIGINT', 'SIGTERM'].forEach(signal => process.on(signal, () => process.exit(0)));

module.exports = { sync, handleUpgrade, isInstalled };
