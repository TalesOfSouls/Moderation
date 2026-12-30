/**
 * Bug reports of the editor/game (hotkey F12)
 *
 * The client writes three files per report (GameEditor/libs/main_loop/scenes/common/bug_report_ui.h):
 *
 *   <name>.txt  "Key: value" lines, an empty line and the text of the user
 *   <name>.qoi  screenshot (missing if it couldn't be taken)
 *   <name>.log  copy of error.log (missing in reports of old versions)
 *
 * <name> = YYYY-MM-DD_hh-mm-ss_<microseconds> (UTC). The files are only read, never changed.
 *
 * error.log consists of plain text (system info, settings) and binary messages (LogMessage in cOMS/log/Log.h).
 */
'use strict';

const fs   = require('node:fs');
const path = require('node:path');

const DIRECTORY = path.resolve(process.env.BUG_REPORTS || path.join(__dirname, '..', '..', 'build', 'editor_win32', 'bug_reports'));

const NAME = /^\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}_\d+$/;

// LogMessage: file*, function*, time, message* (8 bytes each), line (4 bytes), new line character, padding, text
const SLOT_SIZE   = 256;
const SLOT_TIME   = 16;
const SLOT_LINE   = 32;
const SLOT_MARKER = 36;
const SLOT_TEXT   = 40;

// Longer messages are split into several slots
const TEXT_MAX = SLOT_SIZE - SLOT_TEXT - 1;

function filePath (name, ending)
{
    return NAME.test(name) ? path.join(DIRECTORY, name + ending) : null;
}

function read (name, ending)
{
    const file = filePath(name, ending);
    try {
        return file === null ? null : fs.readFileSync(file);
    } catch (error) {
        if (error.code === 'ENOENT') {
            return null;
        }

        throw error;
    }
}

function parseText (name, content)
{
    const text = content.replace(/\r\n/g, '\n');
    const end = text.indexOf('\n\n');
    const facts = {};
    for (const line of (end < 0 ? text : text.slice(0, end)).split('\n')) {
        const m = /^([^:]+): ?(.*)$/.exec(line);
        if (m !== null) {
            facts[m[1]] = m[2];
        }
    }

    return {
        name,
        time: name.slice(0, 10) + ' ' + name.slice(11, 19).replace(/-/g, ':'),
        facts,
        text: end < 0 ? '' : text.slice(end + 2).trimEnd(),
    };
}

/**
 * All reports, newest first
 */
function list ()
{
    let files;
    try {
        files = new Set(fs.readdirSync(DIRECTORY));
    } catch (error) {
        if (error.code === 'ENOENT') {
            return [];
        }

        throw error;
    }

    const reports = [];
    for (const file of files) {
        const name = file.slice(0, -4);
        const content = file.endsWith('.txt') ? read(name, '.txt') : null;
        if (content !== null) {
            reports.push({
                ...parseText(name, content.toString('utf8')),
                hasScreenshot: files.has(name + '.qoi'),
                hasLog: files.has(name + '.log'),
            });
        }
    }

    return reports.sort((a, b) => (a.name < b.name ? 1 : -1));
}

/**
 * System info: sections with a title ("CPU:" + "====="), every section has groups of values
 */
function parseSystem (text)
{
    const sections = [];
    const lines = text.split('\n');
    let groups = [];
    let isNew = true;
    for (let i = 0; i < lines.length; ++i) {
        const line = lines[i].trim();
        if (/^=+$/.test(lines[i + 1] ?? '')) {
            groups = [];
            sections.push({ title: line.replace(/:$/, ''), groups });
            isNew = true;
            ++i;
            continue;
        }

        if (line === '' || sections.length === 0) {
            isNew = true;
            continue;
        }

        const m = /^([^:]+):\s*(.*)$/.exec(line);
        const entry = m === null ? { key: '', value: line } : { key: m[1], value: m[2] };

        // The same key again = next device
        if (isNew || (entry.key !== '' && groups.at(-1).some((e) => e.key === entry.key))) {
            groups.push([]);
            isNew = false;
        }

        groups.at(-1).push(entry);
    }

    return sections;
}

/**
 * Settings: "name value" lines, the comments above a setting are its description
 */
function parseSettings (text)
{
    const groups = [{ title: 'General', values: [] }];
    const lines = text.split('\n').map((line) => line.trim());
    let comment = [];
    for (let i = 0; i < lines.length; ++i) {
        const line = lines[i];
        if (/^\/{8,}$/.test(line)) {
            // Title of a group: comment between two lines
            if (/^\/\/ \S/.test(lines[i + 1] ?? '') && /^\/{8,}$/.test(lines[i + 2] ?? '')) {
                groups.push({ title: lines[i + 1].slice(3), values: [] });
                i += 2;
            }

            comment = [];
        } else if (line === '') {
            comment = [];
        } else if (line.startsWith('//')) {
            if (!/^\/\/=+$/.test(line)) {
                comment.push(line.slice(2).replace(/^ /, ''));
            }
        } else {
            const [, key, value] = /^(\S+)\s*(.*)$/.exec(line);
            groups.at(-1).values.push({ key, value, comment: comment.join('\n') });
            comment = [];
        }
    }

    return groups.filter((group) => group.values.length > 0);
}

// Time of a message in milliseconds, the unit depends on the platform (Windows ms, Linux + Android us)
function slotTime (buffer, offset)
{
    const time = Number(buffer.readBigUInt64LE(offset + SLOT_TIME));

    return time > 1e14 ? time / 1000 : time;
}

function isSlot (buffer, offset)
{
    if (offset + SLOT_TEXT >= buffer.length || buffer[offset + SLOT_MARKER] !== 0x0A || buffer[offset + SLOT_TEXT] === 0) {
        return false;
    }

    // 2020 - 2100
    const time = slotTime(buffer, offset);

    return time > 1577836800000 && time < 4102444800000;
}

function messageType (text)
{
    const type = /^\[([A-Z]+)\]/.exec(text)?.[1] ?? 'TEXT';

    return type === 'WARN' ? 'WARNING' : type;
}

/**
 * Log messages. Large texts are written between the binary messages without any header
 */
function parseMessages (buffer, start)
{
    const messages = [];
    const addText = (from, to) => {
        for (const line of buffer.toString('utf8', from, to).replace(/\0/g, '').split(/\r?\n/)) {
            if (line.trim() !== '') {
                messages.push({ time: null, line: null, type: messageType(line), text: line });
            }
        }
    };

    let last = null;
    let textStart = start;
    let offset = start;
    while (offset < buffer.length) {
        if (!isSlot(buffer, offset)) {
            ++offset;
            last = null;
            continue;
        }

        addText(textStart, offset);

        const end = Math.min(offset + SLOT_SIZE, buffer.length);
        const zero = buffer.indexOf(0, offset + SLOT_TEXT);
        const bytes = buffer.subarray(offset + SLOT_TEXT, zero < 0 ? end : Math.min(zero, end));
        const origin = buffer.toString('hex', offset, offset + SLOT_TIME) + buffer.readInt32LE(offset + SLOT_LINE);

        if (last !== null && last.isFull && last.origin === origin) {
            last.bytes.push(bytes);
        } else {
            last = { origin, bytes: [bytes], message: { time: slotTime(buffer, offset), line: buffer.readInt32LE(offset + SLOT_LINE), type: '', text: '' } };
            messages.push(last.message);
        }

        // A character can be split too -> the bytes are joined first
        last.isFull = bytes.length === TEXT_MAX;
        last.message.text = Buffer.concat(last.bytes).toString('utf8').trimEnd();
        last.message.type = messageType(last.message.text);

        offset = end;
        textStart = end;
    }
    addText(textStart, buffer.length);

    return messages;
}

function parseLog (buffer)
{
    // The two texts are at the start of the file
    let end = 0;
    const section = (title) => {
        const head = '[START] ' + title + '\n';
        const from = buffer.indexOf(head);
        const to = from < 0 ? -1 : buffer.indexOf('[END] ' + title, from);
        if (to < 0) {
            return '';
        }

        const lineEnd = buffer.indexOf('\n', to);
        end = Math.max(end, lineEnd < 0 ? buffer.length : lineEnd + 1);

        return buffer.toString('utf8', from + head.length, to).replace(/\r/g, '');
    };

    const system = parseSystem(section('System Info'));
    const settings = parseSettings(section('Settings Info'));

    return { system, settings, messages: parseMessages(buffer, end) };
}

/**
 * @return {object|null} null if the report doesn't exist
 */
function detail (name)
{
    const content = read(name, '.txt');
    if (content === null) {
        return null;
    }

    const log = read(name, '.log');

    return {
        ...parseText(name, content.toString('utf8')),
        hasScreenshot: fs.existsSync(filePath(name, '.qoi')),
        log: log === null ? null : parseLog(log),
    };
}

module.exports = { DIRECTORY, list, detail, screenshot: (name) => read(name, '.qoi'), parseLog };
