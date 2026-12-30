import { html, $$, get, dateTime, ago } from '../core.js';
import { navigate } from '../app.js';

export async function render (view)
{
    const data = await get('/api/bugs');

    view.innerHTML = String(html`
        <div class="page">
            <div class="page-head"><div><h1>Bug reports</h1><div class="sub">Reports submitted with the hotkey F12, newest first (${data.reports.length}).</div></div></div>
            <div class="panel flush"><div class="table-wrap"><table>
                <thead><tr><th>Time</th><th>Report</th><th>Scene</th><th>Map</th><th>Renderer</th><th>Build</th><th>Files</th></tr></thead>
                <tbody>
                    ${data.reports.map((r) => html`<tr class="clickable" data-bug="${r.name}">
                        <td class="nowrap">${dateTime(r.time)} <span class="muted small">${ago(r.time)}</span></td>
                        <td><a href="/bugs/${r.name}" class="bug-excerpt">${r.text || '(no text)'}</a></td>
                        <td>${r.facts.Scene ?? '-'}</td>
                        <td>${r.facts.Map ?? '-'}</td>
                        <td>${r.facts.Renderer ?? '-'}</td>
                        <td>${r.facts.Build ?? '-'}</td>
                        <td class="nowrap">
                            ${r.hasScreenshot ? html`<span class="badge">screenshot</span>` : ''}
                            ${r.hasLog ? html`<span class="badge">log</span>` : ''}
                        </td>
                    </tr>`)}
                    ${data.reports.length === 0 ? html`<tr class="empty-row"><td colspan="7">No reports in <span class="mono">${data.directory}</span></td></tr>` : ''}
                </tbody>
            </table></div></div>
        </div>`);

    $$('[data-bug]', view).forEach((row) => row.addEventListener('click', (event) => {
        // The link is handled by the router
        if (event.target.closest('a') === null) {
            navigate('/bugs/' + row.dataset.bug);
        }
    }));
}
