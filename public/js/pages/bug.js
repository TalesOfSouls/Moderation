import { html, $, $$, get, num, dateTime, ago, toDate } from '../core.js';

const TABS = { log: 'Log', system: 'System', settings: 'Settings' };

// Order of the filter buttons, all other types follow behind them
const TYPE_ORDER = ['ERROR', 'WARNING', 'INFO', 'PERF'];

const pad = (value, length = 2) => String(value).padStart(length, '0');

function logTime (time)
{
    if (time === null) {
        return '';
    }

    const d = toDate(time / 1000);

    return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds()) + '.' + pad(d.getMilliseconds(), 3);
}

function bytes (value)
{
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let v = Number(value);
    let i = 0;
    while (v >= 1024 && i < units.length - 1) {
        v /= 1024;
        ++i;
    }

    return (Number.isInteger(v) ? v : v.toFixed(1)) + ' ' + units[i];
}

/**
 * Draws a qoi image (https://qoiformat.org), browsers don't support the format
 */
function drawQoi (canvas, data)
{
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    if (data.length < 14 || view.getUint32(0) !== 0x716F6966) {
        throw new Error('The screenshot is damaged');
    }

    canvas.width = view.getUint32(4);
    canvas.height = view.getUint32(8);
    const context = canvas.getContext('2d');
    const image = context.createImageData(canvas.width, canvas.height);
    const out = image.data;
    const seen = new Uint8Array(64 * 4);
    let r = 0;
    let g = 0;
    let b = 0;
    let a = 255;
    let run = 0;
    let p = 14;
    for (let i = 0; i < out.length; i += 4) {
        if (run > 0) {
            --run;
        } else if (p < data.length) {
            const tag = data[p++];
            if (tag >= 0xFE) {
                r = data[p++];
                g = data[p++];
                b = data[p++];
                a = tag === 0xFF ? data[p++] : a;
            } else if (tag < 0x40) {
                [r, g, b, a] = seen.subarray(tag * 4, tag * 4 + 4);
            } else if (tag < 0x80) {
                r = (r + ((tag >> 4) & 3) - 2) & 255;
                g = (g + ((tag >> 2) & 3) - 2) & 255;
                b = (b + (tag & 3) - 2) & 255;
            } else if (tag < 0xC0) {
                const next = data[p++];
                const green = (tag & 63) - 32;
                r = (r + green - 8 + (next >> 4)) & 255;
                g = (g + green) & 255;
                b = (b + green - 8 + (next & 15)) & 255;
            } else {
                run = tag & 63;
            }

            seen.set([r, g, b, a], ((r * 3 + g * 5 + b * 7 + a * 11) % 64) * 4);
        }

        out[i] = r;
        out[i + 1] = g;
        out[i + 2] = b;
        out[i + 3] = 255;
    }
    context.putImageData(image, 0, 0);
}

async function loadScreenshot (view, name)
{
    const canvas = $('#bug-screenshot', view);
    if (canvas === null) {
        return;
    }

    try {
        const response = await fetch('/api/bugs/' + name + '/screenshot', { credentials: 'same-origin' });
        if (!response.ok) {
            throw new Error('The screenshot could not be loaded (' + response.status + ')');
        }

        drawQoi(canvas, new Uint8Array(await response.arrayBuffer()));
    } catch (error) {
        canvas.parentElement.textContent = error.message;
    }
}

/**
 * Readable values of the system info, null = nothing to show (e.g. unused display slots)
 */
function systemGroup (title, group)
{
    const name = group.find((e) => e.key === 'Name')?.value;
    if (title === 'Display') {
        const m = /^(.*?)\s*Width: (\d+) Height: (\d+) Hz: (\d+) Primary: (\d)/.exec(name ?? '');
        if (m !== null) {
            return m[2] === '0' ? null : [{ key: m[1], value: m[2] + ' x ' + m[3] + ', ' + m[4] + ' Hz' + (m[5] === '1' ? ', primary' : '') }];
        }
    }

    if (name === '') {
        return null;
    }

    return group.flatMap(({ key, value }) => {
        const drive = /^Total (\d+) Free (\d+)$/.exec(value);
        if (drive !== null) {
            return [{ key: 'Total', value: bytes(drive[1]) }, { key: 'Free', value: bytes(drive[2]) }];
        }

        const cache = /^Size (\d+) Line (\d+)$/.exec(value);
        if (cache !== null) {
            return cache[1] === '0' ? [] : [{ key: key + ' cache', value: bytes(cache[1]) + ', line ' + cache[2] + ' B' }];
        }

        // The address is filled with zeros
        const mac = key === 'MAC' ? /^([0-9A-F]{12})0*$/i.exec(value) : null;
        if (mac !== null) {
            return [{ key, value: mac[1].match(/../g).join(':') }];
        }

        if (/^\d+( MB)?$/.test(value) && (key === 'VRAM' || key === 'Memory')) {
            return [{ key, value: bytes(parseInt(value, 10) * 1024 * 1024) }];
        }

        // Titles without values
        return key === '' || value === '' ? [] : [{ key, value }];
    });
}

function systemHtml (system)
{
    return html`<div class="bug-cards">
        ${system.map((section) => html`<div class="panel"><h3>${section.title}</h3>
            ${section.groups.map((group) => systemGroup(section.title, group)).filter((group) => group !== null && group.length > 0).map((group) => html`
                <dl class="facts">${group.map((e) => html`<dt>${e.key}</dt><dd>${e.value}</dd>`)}</dl>`)}
        </div>`)}
    </div>`;
}

function settingsHtml (settings)
{
    return html`<div class="bug-cards wide">
        ${settings.map((group) => html`<div class="panel"><h3>${group.title}</h3>
            <dl class="facts">${group.values.map((e) => html`
                <dt class="mono" title="${e.comment}">${e.key}</dt><dd class="mono">${e.value === '' ? html`<span class="muted">-</span>` : e.value}</dd>`)}</dl>
        </div>`)}
    </div>`;
}

function logHtml (messages)
{
    const counts = {};
    for (const message of messages) {
        counts[message.type] = (counts[message.type] ?? 0) + 1;
    }

    const order = (type) => (TYPE_ORDER.includes(type) ? TYPE_ORDER.indexOf(type) : TYPE_ORDER.length);
    const types = Object.keys(counts).sort((a, b) => order(a) - order(b));

    return html`
        <div class="filters" id="log-filters">
            ${types.map((type) => html`<button type="button" class="small log-type active" data-type="${type}">${type} <span class="muted">${num(counts[type])}</span></button>`)}
            <input type="search" id="log-search" placeholder="Search in the log…">
            <span class="small muted" id="log-count"></span>
        </div>
        <div class="log" id="log-lines">
            ${messages.map((m) => html`<div class="log-line" data-type="${m.type}"><time>${logTime(m.time)}</time><b>${m.type}</b><span>${m.text.replace(/^\[[A-Z]+\] ?/, '')}</span></div>`)}
        </div>`;
}

function setupLog (root)
{
    const lines = $$('.log-line', root);
    const texts = lines.map((line) => line.textContent.toLowerCase());
    const search = $('#log-search', root);

    const update = () => {
        const types = new Set($$('.log-type.active', root).map((button) => button.dataset.type));
        const text = search.value.trim().toLowerCase();
        let count = 0;
        lines.forEach((line, i) => {
            line.hidden = !types.has(line.dataset.type) || !texts[i].includes(text);
            count += line.hidden ? 0 : 1;
        });
        $('#log-count', root).textContent = num(count) + ' of ' + num(lines.length) + ' lines';
    };

    $$('.log-type', root).forEach((button) => button.addEventListener('click', () => {
        button.classList.toggle('active');
        update();
    }));
    search.addEventListener('input', update);
    update();
}

export async function render (view, [name])
{
    const report = await get('/api/bugs/' + name);
    const log = report.log;
    const facts = Object.entries(report.facts).filter(([key]) => key !== 'Date' && key !== 'Screenshot');

    view.innerHTML = String(html`
        <div class="page">
            <div class="page-head">
                <div><h1>Bug report</h1><div class="sub">${dateTime(report.time)} (${ago(report.time)})</div></div>
                <div class="actions"><a class="button" href="/bugs">All reports</a></div>
            </div>
            <div class="grid side">
                <div class="panel bug-image">
                    ${report.hasScreenshot ? html`<canvas id="bug-screenshot" title="Click for full screen"></canvas>` : html`<span class="muted">No screenshot</span>`}
                </div>
                <div class="stack">
                    <div class="panel"><h2>Report of the user</h2><div class="bug-text">${report.text || html`<span class="muted">No text</span>`}</div></div>
                    <div class="panel"><h2>State</h2><dl class="facts">${facts.map(([key, value]) => html`<dt>${key}</dt><dd>${value}</dd>`)}</dl></div>
                </div>
            </div>
            ${log === null ? html`<div class="info-box" style="margin-top:14px">This report has no log.</div>` : html`
                <div class="tabs">${Object.entries(TABS).map(([key, label]) => html`<button type="button" data-tab="${key}" class="${key === 'log' ? 'active' : ''}">${label}</button>`)}</div>
                <div data-panel="log">${logHtml(log.messages)}</div>
                <div data-panel="system" hidden>${systemHtml(log.system)}</div>
                <div data-panel="settings" hidden>${settingsHtml(log.settings)}</div>`}
        </div>`);

    $('#bug-screenshot', view)?.addEventListener('click', (event) => event.currentTarget.requestFullscreen());
    $$('[data-tab]', view).forEach((button) => button.addEventListener('click', () => {
        $$('[data-tab]', view).forEach((b) => b.classList.toggle('active', b === button));
        $$('[data-panel]', view).forEach((panel) => { panel.hidden = panel.dataset.panel !== button.dataset.tab; });
    }));

    if (log !== null) {
        setupLog($('[data-panel="log"]', view));
    }

    loadScreenshot(view, name);
}
