const express = require('express');
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');

const app = express();
const server = http.createServer(app);
const PORT = 3366;

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));
app.use('/images', express.static(path.join(__dirname, 'images')));

const DB_FILE = path.join(__dirname, 'printers.json');

function getPrinters() {
    if (!fs.existsSync(DB_FILE)) return [];
    try {
        return JSON.parse(fs.readFileSync(DB_FILE));
    } catch (e) {
        return [];
    }
}

function savePrinters(printers) {
    fs.writeFileSync(DB_FILE, JSON.stringify(printers, null, 2));
}

// Virtual/container/VPN interfaces that never hold printers (Docker, bridges, VMs, VPNs)
const VIRTUAL_IFACE = /^(docker|br-|veth|virbr|vmnet|vboxnet|cni|flannel|cali|podman|lxc|lxd|zt|tailscale|wg|tun|tap|utun)/i;
// Never scan more than a /22 (1022 hosts) per interface, to keep the scan fast
const MIN_SCAN_PREFIX = 22;

const ipToInt = (ip) => ip.split('.').reduce((acc, o) => ((acc << 8) | parseInt(o, 10)) >>> 0, 0);
const intToIp = (n) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');

// Returns every host IP on the local network(s) worth probing for Moonraker
function getScanTargets() {
    const all = [];
    for (const [name, nets] of Object.entries(os.networkInterfaces())) {
        for (const net of nets || []) {
            if (net.family !== 'IPv4' && net.family !== 4) continue;
            if (net.internal || net.address.startsWith('169.254.')) continue;
            all.push({ name, address: net.address, netmask: net.netmask });
        }
    }

    // Prefer physical interfaces; fall back to anything if that leaves nothing
    const physical = all.filter(i => !VIRTUAL_IFACE.test(i.name));
    const candidates = physical.length ? physical : all;

    const targets = new Set();
    for (const iface of candidates) {
        const addr = ipToInt(iface.address);
        const realPrefix = ipToInt(iface.netmask).toString(2).replace(/0/g, '').length;
        if (realPrefix > 30) continue; // point-to-point links, no other hosts
        const prefix = Math.max(realPrefix, MIN_SCAN_PREFIX);
        const mask = (0xFFFFFFFF << (32 - prefix)) >>> 0;
        const network = (addr & mask) >>> 0;
        const broadcast = (network | (~mask >>> 0)) >>> 0;
        for (let ip = network + 1; ip < broadcast; ip++) {
            if (ip !== addr) targets.add(intToIp(ip));
        }
    }

    if (targets.size === 0) {
        for (let j = 1; j < 255; j++) targets.add(`192.168.0.${j}`);
    }
    return [...targets];
}

// Helper to query Moonraker for its actual hostname/printer name
async function fetchMoonrakerName(ip) {
    return new Promise((resolve) => {
        const reqTimer = setTimeout(() => resolve(`Printer (${ip})`), 500);
        http.get(`http://${ip}:7125/printer/info`, (res) => {
            let data = '';
            res.on('data', chunk => data += chunk);
            res.on('end', () => {
                clearTimeout(reqTimer);
                try {
                    const json = JSON.parse(data);
                    const hostname = json?.result?.hostname;
                    resolve(hostname ? hostname : `Printer (${ip})`);
                } catch (e) {
                    resolve(`Printer (${ip})`);
                }
            });
        }).on('error', () => {
            clearTimeout(reqTimer);
            resolve(`Printer (${ip})`);
        });
    });
}

app.get('/api/printers', (req, res) => {
    res.json(getPrinters());
});

app.post('/api/printers', async (req, res) => {
    let { name, ip, port, webcamPort, webcamPath, cameraEnabled, rotation, mirror } = req.body;
    const printers = getPrinters();
    
    if (!name || name.startsWith('Printer (')) {
        name = await fetchMoonrakerName(ip);
    }

    const newPrinter = {
        name,
        ip,
        port: port || 7125,
        webcamPort: webcamPort || 8080,
        webcamPath: webcamPath || '/webcam/?action=stream',
        cameraEnabled: cameraEnabled !== undefined ? cameraEnabled : true,
        rotation: rotation !== undefined ? parseInt(rotation) : 0,
        mirror: mirror !== undefined ? mirror : false
    };

    printers.push(newPrinter);
    savePrinters(printers);
    res.json({ success: true, printer: newPrinter });
});

app.put('/api/printers/:oldIp', (req, res) => {
    const { oldIp } = req.params;
    const { name, ip, port, webcamPort, webcamPath, cameraEnabled, rotation, mirror } = req.body;
    let printers = getPrinters();
    
    printers = printers.map(p => {
        if (p.ip === oldIp) {
            return {
                ...p,
                name: name !== undefined ? name : p.name,
                ip: ip !== undefined ? ip : p.ip,
                port: port !== undefined ? port : p.port,
                webcamPort: webcamPort !== undefined ? webcamPort : p.webcamPort,
                webcamPath: webcamPath !== undefined ? webcamPath : p.webcamPath,
                cameraEnabled: cameraEnabled !== undefined ? cameraEnabled : p.cameraEnabled,
                rotation: rotation !== undefined ? parseInt(rotation) : (p.rotation || 0),
                mirror: mirror !== undefined ? mirror : (p.mirror || false)
            };
        }
        return p;
    });

    savePrinters(printers);
    res.json({ success: true });
});

app.delete('/api/printers/:ip', (req, res) => {
    const { ip } = req.params;
    let printers = getPrinters();
    printers = printers.filter(p => p.ip !== ip);
    savePrinters(printers);
    res.json({ success: true });
});

app.get('/api/printers/scan', async (req, res) => {
    const existing = getPrinters();
    const existingIps = new Set(existing.map(p => p.ip));
    const targets = getScanTargets().filter(ip => !existingIps.has(ip));

    let foundPrinters = [];
    const batchSize = 64; // Controlled concurrency to prevent socket saturation

    for (let i = 0; i < targets.length; i += batchSize) {
        const batchPromises = [];
        for (const testIp of targets.slice(i, i + batchSize)) {
            batchPromises.push(
                new Promise((resolve) => {
                    const reqTimer = setTimeout(() => {
                        probe.destroy(); // free the socket instead of leaving it hanging
                        resolve(null);
                    }, 600);
                    const probe = http.get(`http://${testIp}:7125/printer/info`, (response) => {
                        let data = '';
                        response.on('data', chunk => data += chunk);
                        response.on('end', () => {
                            clearTimeout(reqTimer);
                            if (response.statusCode === 200) {
                                try {
                                    const json = JSON.parse(data);
                                    const hostname = json?.result?.hostname || `Printer (${testIp})`;
                                    resolve({ name: hostname, ip: testIp, port: 7125 });
                                } catch (e) {
                                    resolve({ name: `Printer (${testIp})`, ip: testIp, port: 7125 });
                                }
                            } else {
                                resolve(null);
                            }
                        });
                    }).on('error', () => {
                        clearTimeout(reqTimer);
                        resolve(null);
                    });
                })
            );
        }

        const results = await Promise.all(batchPromises);
        results.forEach(p => {
            if (p !== null && !foundPrinters.some(existingP => existingP.ip === p.ip)) {
                foundPrinters.push(p);
            }
        });
    }

    res.json(foundPrinters);
});

app.get('/api/system/stats', (req, res) => {
    const procMemory = process.memoryUsage();
    const totalMem = os.totalmem();
    const freeMem = os.freemem();
    const usedMem = totalMem - freeMem;

    res.json({
        moonitorRss: procMemory.rss,
        systemTotal: totalMem,
        systemUsed: usedMem,
        systemPct: ((usedMem / totalMem) * 100).toFixed(1)
    });
});

server.listen(PORT, () => {
    console.log(`Moonitor server running at http://localhost:${PORT}`);
});