// /csat: the survey results (admins only). Everything comes from
// GET /api/csat/summary?days=N and is drawn with textContent / SVG nodes only:
// comments are free text from other people.
(function () {
    'use strict';

    const FACES = { 1: '😠', 2: '🙁', 3: '😐', 4: '🙂', 5: '😍' };
    const FACE_WORDS = { 1: 'Bardzo słabo', 2: 'Słabo', 3: 'Średnio', 4: 'Dobrze', 5: 'Świetnie' };
    const TRIGGER_TEXT = { reserve: 'po rezerwacji prezentu', bought: 'po oznaczeniu zakupu', other: '' };
    const SVG_NS = 'http://www.w3.org/2000/svg';

    const statusLine = document.getElementById('csatStatus');
    const content = document.getElementById('csatContent');
    const periodButtons = document.querySelectorAll('.csat-periods button');
    let days = 30;
    let token = 0;

    function node(tag, className, text) {
        const element = document.createElement(tag);
        if (className) element.className = className;
        if (text !== undefined) element.textContent = text;
        return element;
    }

    function svg(tag, attributes) {
        const element = document.createElementNS(SVG_NS, tag);
        Object.keys(attributes || {}).forEach(key => element.setAttribute(key, attributes[key]));
        return element;
    }

    const decimal = value => (value === null ? '-' : value.toLocaleString('pl-PL', { minimumFractionDigits: 1, maximumFractionDigits: 1 }));
    const percent = value => (value === null ? '-' : value + '%');
    const shortDate = iso => new Date(iso).toLocaleDateString('pl-PL', { day: '2-digit', month: '2-digit' });
    const longDate = iso => new Date(iso).toLocaleString('pl-PL', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' });

    function renderKpis(data) {
        document.getElementById('kpiCsat').textContent = percent(data.csat);
        document.getElementById('kpiAverage').textContent = decimal(data.average);
        document.getElementById('kpiTotal').textContent = String(data.total);
    }

    function renderDistribution(data) {
        const box = document.getElementById('distribution');
        box.textContent = '';
        [5, 4, 3, 2, 1].forEach(score => {
            const count = data.distribution[score] || 0;
            const share = data.total ? Math.round((count / data.total) * 100) : 0;
            const row = node('div', 'csat-dist-row');
            const label = node('span', 'csat-dist-face', FACES[score] + ' ' + score);
            label.title = FACE_WORDS[score];
            const bar = node('div', 'csat-bar');
            bar.setAttribute('role', 'img');
            bar.setAttribute('aria-label', FACE_WORDS[score] + ': ' + count + ' (' + share + '%)');
            const fill = node('span');
            fill.style.width = share + '%';
            bar.appendChild(fill);
            row.appendChild(label);
            row.appendChild(bar);
            row.appendChild(node('span', 'csat-dist-count', count + ' (' + share + '%)'));
            box.appendChild(row);
        });
    }

    function renderTrend(data) {
        const box = document.getElementById('trend');
        box.textContent = '';
        const weeks = data.weekly;
        if (!weeks.some(week => week.count > 0)) {
            box.appendChild(node('p', 'csat-empty', 'Brak odpowiedzi w tym okresie.'));
            return;
        }
        const W = 600, H = 200, left = 34, right = 10, top = 12, bottom = 28;
        const plotW = W - left - right, plotH = H - top - bottom;
        const x = index => left + (weeks.length === 1 ? plotW / 2 : (plotW * index) / (weeks.length - 1));
        const y = value => top + plotH * (1 - value / 100);

        const chart = svg('svg', { class: 'csat-chart', viewBox: '0 0 ' + W + ' ' + H, role: 'img' });
        const latest = weeks.filter(week => week.count > 0).pop();
        chart.setAttribute('aria-label', 'Trend tygodniowy CSAT. Ostatni tydzień z odpowiedziami: ' + latest.csat + '% (' + latest.count + ' odp.).');

        [0, 50, 100].forEach(level => {
            chart.appendChild(svg('line', { class: 'axis', x1: left, x2: W - right, y1: y(level), y2: y(level) }));
            const label = svg('text', { class: 'grid-label', x: left - 6, y: y(level) + 4, 'text-anchor': 'end' });
            label.textContent = level + '%';
            chart.appendChild(label);
        });

        // line segments only between weeks that have answers next to each other
        let segment = [];
        const flush = () => {
            if (segment.length > 1) chart.appendChild(svg('polyline', { class: 'line', points: segment.map(p => p.join(',')).join(' ') }));
            segment = [];
        };
        weeks.forEach((week, index) => {
            if (week.count === 0) { flush(); return; }
            segment.push([x(index), y(week.csat)]);
        });
        flush();
        weeks.forEach((week, index) => {
            if (week.count === 0) return;
            const dot = svg('circle', { class: 'dot', cx: x(index), cy: y(week.csat), r: 5 });
            const title = svg('title');
            title.textContent = 'Tydzień od ' + shortDate(week.weekStart) + ': ' + week.csat + '%, średnia ' + decimal(week.average) + ', odpowiedzi: ' + week.count;
            dot.appendChild(title);
            chart.appendChild(dot);
        });
        const every = weeks.length > 8 ? 2 : 1;
        weeks.forEach((week, index) => {
            if (index % every !== 0) return;
            const label = svg('text', { class: 'x-label', x: x(index), y: H - 8, 'text-anchor': 'middle' });
            label.textContent = shortDate(week.weekStart);
            chart.appendChild(label);
        });
        box.appendChild(chart);

        // the same numbers as a table for screen readers
        const table = node('table', 'visually-hidden');
        const head = node('tr');
        ['Tydzień od', 'CSAT', 'Średnia', 'Odpowiedzi'].forEach(text => head.appendChild(node('th', '', text)));
        table.appendChild(head);
        weeks.forEach(week => {
            const row = node('tr');
            [shortDate(week.weekStart), percent(week.csat), decimal(week.average), String(week.count)].forEach(text => row.appendChild(node('td', '', text)));
            table.appendChild(row);
        });
        box.appendChild(table);
    }

    function renderComments(data) {
        const box = document.getElementById('comments');
        box.textContent = '';
        if (!data.comments.length) {
            box.appendChild(node('p', 'csat-empty', 'Brak komentarzy w tym okresie.'));
            return;
        }
        data.comments.forEach(item => {
            const entry = node('div', 'csat-comment');
            const head = node('div', 'csat-comment-head');
            const face = node('span', 'csat-comment-face', FACES[item.score] || '');
            face.setAttribute('aria-label', 'Ocena ' + item.score + ' z 5: ' + (FACE_WORDS[item.score] || ''));
            head.appendChild(face);
            head.appendChild(node('span', '', item.score + '/5'));
            head.appendChild(node('span', '', longDate(item.createdAt)));
            if (TRIGGER_TEXT[item.trigger]) head.appendChild(node('span', '', TRIGGER_TEXT[item.trigger]));
            entry.appendChild(head);
            entry.appendChild(node('p', 'csat-comment-text', item.comment));
            box.appendChild(entry);
        });
    }

    function setStatus(text, isError) {
        statusLine.textContent = text;
        statusLine.className = 'csat-status' + (isError ? ' is-error' : '');
        statusLine.hidden = !text;
    }

    function load() {
        const mine = ++token;
        setStatus('Ładowanie…');
        fetch('/api/csat/summary?days=' + days, { credentials: 'same-origin', cache: 'no-store' })
            .then(response => {
                if (response.status === 401) { window.location.href = '/'; return null; }
                if (response.status === 403) throw new Error('Brak uprawnień do tej strony.');
                if (!response.ok) throw new Error('Nie udało się pobrać wyników.');
                return response.json();
            })
            .then(data => {
                if (!data || mine !== token) return;
                renderKpis(data);
                renderDistribution(data);
                renderTrend(data);
                renderComments(data);
                content.hidden = false;
                setStatus(data.total ? '' : 'Nikt jeszcze nie odpowiedział w tym okresie.');
            })
            .catch(error => {
                if (mine !== token) return;
                content.hidden = true;
                setStatus(error.message, true);
            });
    }

    periodButtons.forEach(button => {
        button.addEventListener('click', () => {
            days = Number(button.dataset.days);
            periodButtons.forEach(other => other.setAttribute('aria-pressed', other === button ? 'true' : 'false'));
            load();
        });
    });
    load();
})();
