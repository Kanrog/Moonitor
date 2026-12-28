// Player for Prusa cameras: go2rtc's own player, fitted to Moonitor's cards.
import { VideoRTC } from './vendor/video-rtc.js';

const STALL_TIMEOUT = 10000; // ms without new video before the stream counts as lost

class PrusaCamera extends VideoRTC {
    constructor() {
        super();
        this.mode = 'mse,mp4';
        this.media = 'video';
        this.onStatus = () => {};
        this.lastTime = 0;
        this.lastProgress = 0;
        this.watchdog = null;
    }

    oninit() {
        super.oninit();
        this.video.controls = false;
        this.video.muted = true;
        this.video.addEventListener('timeupdate', () => this.progress());
    }

    progress() {
        if (this.video.currentTime === this.lastTime) return;
        this.lastTime = this.video.currentTime;
        this.lastProgress = Date.now();
        this.onStatus('live');
    }

    onconnect() {
        const started = super.onconnect();
        if (started) this.lastProgress = Date.now();
        return started;
    }

    onopen() {
        const modes = super.onopen();
        const ws = this.ws;
        // A camera that cannot be reached is only reported, so reconnect to try again
        this.onmessage.moonitor = (msg) => {
            if (msg.type !== 'error') return;
            console.warn('Prusa camera:', msg.value);
            this.failure = /codecs not matched/i.test(msg.value) ? 'unsupported' : 'offline';
            this.onStatus(this.failure);
            ws.close();
        };
        // MSE has timeupdate; the mp4 fallback draws pictures into the poster instead
        if (modes.includes('mp4')) {
            const draw = this.ondata;
            this.ondata = (data) => { draw(data); this.lastProgress = Date.now(); this.onStatus('live'); };
        }
        clearInterval(this.watchdog);
        this.watchdog = setInterval(() => {
            if (this.ws !== ws) return clearInterval(this.watchdog);
            if (Date.now() - this.lastProgress > STALL_TIMEOUT) ws.close();
        }, 2000);
        return modes;
    }

    onclose() {
        clearInterval(this.watchdog);
        const reconnecting = super.onclose();
        if (reconnecting) this.onStatus(this.failure || 'offline');
        this.failure = null;
        return reconnecting;
    }

    ondisconnect() {
        clearInterval(this.watchdog);
        super.ondisconnect();
    }

    // Ends the stream at once and for good
    destroy() {
        this.onStatus = () => {};
        clearTimeout(this.reconnectTID);
        clearTimeout(this.disconnectTID);
        this.wsURL = '';
        if (this.video) this.ondisconnect();
        this.remove();
    }
}

customElements.define('prusa-camera', PrusaCamera);
