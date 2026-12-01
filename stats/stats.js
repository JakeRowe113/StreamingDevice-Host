function getTodayFormatted() {
    const d = new Date();
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${year}${month}${day}`;
}

const todayStr = getTodayFormatted();

const LEAGUE_GROUPS = [
    {
        label: 'Pro',
        leagues: [
            { key: 'nfl', abbr: 'NFL', title: 'NFL', sport: 'football', league: 'nfl', icon: 'https://upload.wikimedia.org/wikipedia/en/a/a2/National_Football_League_logo.svg', inToday: true },
            { key: 'nba', abbr: 'NBA', title: 'NBA', sport: 'basketball', league: 'nba', icon: 'https://upload.wikimedia.org/wikipedia/en/0/03/National_Basketball_Association_logo.svg', inToday: true },
            { key: 'mlb', abbr: 'MLB', title: 'MLB', sport: 'baseball', league: 'mlb', icon: 'https://upload.wikimedia.org/wikipedia/commons/a/a6/Major_League_Baseball_logo.svg', inToday: true },
            { key: 'nhl', abbr: 'NHL', title: 'NHL', sport: 'hockey', league: 'nhl', icon: 'https://upload.wikimedia.org/wikipedia/en/3/3a/05_NHL_Shield.svg', inToday: true },
            { key: 'wnba', abbr: 'WNBA', title: 'WNBA', sport: 'basketball', league: 'wnba', icon: 'https://a.espncdn.com/combiner/i?img=/i/teamlogos/leagues/500/wnba.png', inToday: true }
        ]
    },
    {
        label: 'College',
        leagues: [
            { key: 'college-football', abbr: 'NCAAF', title: 'College Football', sport: 'football', league: 'college-football', icon: 'https://a.espncdn.com/combiner/i?img=/redesign/assets/img/icons/ESPN-icon-football-college.png', inToday: true },
            { key: 'mens-college-basketball', abbr: 'NCAAM', title: "Men's College Basketball", sport: 'basketball', league: 'mens-college-basketball', icon: 'https://a.espncdn.com/combiner/i?img=/redesign/assets/img/icons/ESPN-icon-basketball.png', inToday: true },
            { key: 'womens-college-basketball', abbr: 'NCAAW', title: "Women's College Basketball", sport: 'basketball', league: 'womens-college-basketball', icon: 'https://a.espncdn.com/combiner/i?img=/redesign/assets/img/icons/ESPN-icon-basketball.png', inToday: true },
            { key: 'college-baseball', abbr: 'NCAA BB', title: 'College Baseball', sport: 'baseball', league: 'college-baseball', icon: 'https://a.espncdn.com/combiner/i?img=/redesign/assets/img/icons/ESPN-icon-baseball.png', inToday: false }
        ]
    },
    {
        label: 'Soccer',
        leagues: [
            { key: 'mls', abbr: 'MLS', title: 'MLS', sport: 'soccer', league: 'usa.1', icon: 'https://a.espncdn.com/combiner/i?img=/i/leaguelogos/soccer/500/19.png', inToday: true },
            { key: 'epl', abbr: 'Premier League', title: 'Premier League', sport: 'soccer', league: 'eng.1', icon: 'https://a.espncdn.com/combiner/i?img=/i/leaguelogos/soccer/500/23.png', inToday: true },
            { key: 'ucl', abbr: 'Champions League', title: 'UEFA Champions League', sport: 'soccer', league: 'uefa.champions', icon: 'https://a.espncdn.com/combiner/i?img=/i/leaguelogos/soccer/500/2.png', inToday: true },
            { key: 'laliga', abbr: 'La Liga', title: 'La Liga', sport: 'soccer', league: 'esp.1', icon: 'https://a.espncdn.com/combiner/i?img=/i/leaguelogos/soccer/500/15.png', inToday: false },
            { key: 'bundesliga', abbr: 'Bundesliga', title: 'Bundesliga', sport: 'soccer', league: 'ger.1', icon: 'https://a.espncdn.com/combiner/i?img=/i/leaguelogos/soccer/500/10.png', inToday: false },
            { key: 'seriea', abbr: 'Serie A', title: 'Serie A', sport: 'soccer', league: 'ita.1', icon: 'https://a.espncdn.com/combiner/i?img=/i/leaguelogos/soccer/500/12.png', inToday: false },
            { key: 'ligamx', abbr: 'Liga MX', title: 'Liga MX', sport: 'soccer', league: 'mex.1', icon: 'https://a.espncdn.com/combiner/i?img=/i/leaguelogos/soccer/500/22.png', inToday: false }
        ]
    },
    {
        label: 'Combat & More',
        leagues: [
            { key: 'ufc', abbr: 'UFC', title: 'UFC', sport: 'mma', league: 'ufc', icon: 'https://a.espncdn.com/combiner/i?img=/redesign/assets/img/icons/ESPN-icon-mma.png', noDateParam: true, inToday: true },
            { key: 'f1', abbr: 'F1', title: 'Formula 1', sport: 'racing', league: 'f1', icon: 'https://a.espncdn.com/combiner/i?img=/redesign/assets/img/icons/ESPN-icon-rpm.png', noDateParam: true, inToday: true },
            { key: 'pga', abbr: 'PGA Tour', title: 'PGA Tour', sport: 'golf', league: 'pga', icon: 'https://a.espncdn.com/combiner/i?img=/redesign/assets/img/icons/ESPN-icon-golf.png', noDateParam: true, inToday: true },
            { key: 'atp', abbr: 'ATP Tennis', title: 'ATP Tennis', sport: 'tennis', league: 'atp', icon: 'https://a.espncdn.com/combiner/i?img=/redesign/assets/img/icons/ESPN-icon-tennis.png', noDateParam: true, inToday: false },
            { key: 'wta', abbr: 'WTA Tennis', title: 'WTA Tennis', sport: 'tennis', league: 'wta', icon: 'https://a.espncdn.com/combiner/i?img=/redesign/assets/img/icons/ESPN-icon-tennis.png', noDateParam: true, inToday: false }
        ]
    }
];

const ALL_LEAGUES = LEAGUE_GROUPS.flatMap(g => g.leagues);
const LEAGUE_BY_KEY = new Map(ALL_LEAGUES.map(l => [l.key, l]));
const STATIC_SLUGS = new Set(ALL_LEAGUES.map(l => `${l.sport}/${l.league}`));

function getScoreboardUrl(lg) {
    const base = `https://site.api.espn.com/apis/site/v2/sports/${lg.sport}/${lg.league}/scoreboard`;
    return lg.noDateParam ? base : `${base}?dates=${todayStr}`;
}

let currentLeague = 'all';
let currentDynamicKey = null;
let activeFsGameId = null;
let activeFsMeta = null;
let fsRefreshInterval = null;
let listRefreshInterval = null;
let currentDetailedStats = null;

const dynamicLeaguesMap = new Map();
const eventCacheById = new Map();

function renderStaticSidebarTabs() {
    const container = document.getElementById('static-league-tabs');
    if (!container) return;

    container.innerHTML = LEAGUE_GROUPS.map(group => `
        <div class="tab-section-label">${group.label}</div>
        ${group.leagues.map(lg => `
            <button class="tab-btn" data-league="${lg.key}" onclick="switchTab('${lg.key}')">
                <img src="${lg.icon}" class="tab-logo" alt="${lg.abbr}" onerror="this.style.opacity='0.2'">
                ${lg.abbr}
            </button>
        `).join('')}
    `).join('');
}

function getTabBtns() {
    return document.querySelectorAll('.tab-btn');
}

function switchTab(leagueKey) {
    getTabBtns().forEach(b => b.classList.remove('active'));
    document.querySelectorAll('.view').forEach(v => v.classList.remove('active'));

    const btn = document.querySelector(`.tab-btn[data-league="${leagueKey}"]`);
    if (btn) btn.classList.add('active');

    currentLeague = leagueKey;
    currentDynamicKey = null;

    if (leagueKey === 'all') {
        document.getElementById('all-games').classList.add('active');
        fetchAllGames('all-list');
    } else {
        const lg = LEAGUE_BY_KEY.get(leagueKey);
        document.getElementById('league-view').classList.add('active');
        document.getElementById('league-view-title').textContent = lg ? lg.title : leagueKey.toUpperCase();
        document.getElementById('league-list').innerHTML = `<div class="empty-state">Loading games...</div>`;
        fetchLeague(leagueKey, 'league-list');
    }
}

function switchDynamicTab(dynKey) {
    const info = dynamicLeaguesMap.get(dynKey);
    if (!info) return;

    getTabBtns().forEach(b => b.classList.remove('active'));
    document.querySelectorAll('.view').forEach(v => v.classList.remove('active'));

    const btn = document.querySelector(`.tab-btn[data-dyn-key="${CSS.escape(dynKey)}"]`);
    if (btn) btn.classList.add('active');

    document.getElementById('league-view').classList.add('active');
    document.getElementById('league-view-title').textContent = info.name || info.abbr;

    currentLeague = `dyn:${dynKey}`;
    currentDynamicKey = dynKey;

    const listEl = document.getElementById('league-list');
    if (listEl) {
        listEl.innerHTML = info.events && info.events.length
            ? renderGamesHTML(info.events, false)
            : `<div class="empty-state">No games scheduled today.</div>`;
    }
}

function getCompetitorDisplay(c) {
    if (!c) return { name: 'TBD', abbr: 'TBD', logo: '', color: '' };
    if (c.team) {
        return {
            name: c.team.shortDisplayName || c.team.displayName || c.team.name || 'TBD',
            abbr: c.team.abbreviation || c.team.shortDisplayName || c.team.name || 'TBD',
            logo: (c.team.logos && c.team.logos[0] && c.team.logos[0].href) || c.team.logo || '',
            color: (c.team.color || '').replace('#', '')
        };
    }
    if (c.athlete) {
        return {
            name: c.athlete.shortName || c.athlete.displayName || c.athlete.fullName || 'TBD',
            abbr: c.athlete.shortName || c.athlete.displayName || 'TBD',
            logo: (c.athlete.headshot && c.athlete.headshot.href) || (c.athlete.flag && c.athlete.flag.href) || '',
            color: ''
        };
    }
    return { name: 'TBD', abbr: 'TBD', logo: '', color: '' };
}

function normalizeHeaderEvent(ev, sportSlug, leagueSlug, leagueAbbr) {
    const rawCompetitors = Array.isArray(ev.competitors) ? ev.competitors : [];
    const competitors = rawCompetitors.map((c, idx) => ({
        homeAway: c.homeAway || (idx === 0 ? 'away' : 'home'),
        score: c.score !== undefined ? String(c.score) : '',
        winner: !!c.winner,
        record: c.record ? [{ summary: c.record }] : [],
        team: {
            shortDisplayName: c.shortDisplayName || c.name || c.displayName || 'TBD',
            name: c.name || c.displayName || 'TBD',
            abbreviation: c.abbreviation || c.shortDisplayName || c.name || '',
            logo: c.logo || c.logoDark || '',
            color: (c.color || '').replace('#', '')
        }
    }));

    const broadcastName = ev.broadcast || (ev.broadcasts && ev.broadcasts[0] && (ev.broadcasts[0].name || (ev.broadcasts[0].names && ev.broadcasts[0].names[0]))) || '';
    const state = ev.status === 'in' || ev.status === 'pre' || ev.status === 'post' ? ev.status : 'pre';

    return {
        id: String(ev.id || `${leagueSlug}_${Math.random().toString(36).slice(2, 8)}`),
        name: ev.name || ev.shortName || '',
        shortName: ev.shortName || ev.name || '',
        date: ev.date || new Date().toISOString(),
        leagueKey: `${sportSlug}/${leagueSlug}`,
        sportSlug,
        leagueSlug,
        leagueAbbr,
        fromHeader: true,
        status: {
            type: {
                state,
                shortDetail: ev.summary || (state === 'in' ? 'LIVE' : state === 'post' ? 'FINAL' : 'Scheduled'),
                detail: ev.summary || (state === 'in' ? 'LIVE' : state === 'post' ? 'FINAL' : 'Scheduled')
            }
        },
        competitions: [{
            date: ev.date || new Date().toISOString(),
            broadcasts: broadcastName ? [{ names: [broadcastName] }] : [],
            competitors
        }]
    };
}

function renderLeaderboardCard(game, comp, showLeaguePill) {
    const state = (game.status && game.status.type && game.status.type.state) || 'pre';
    const isLive = state === 'in';
    const statusClass = isLive ? 'live' : state;
    const statusText = (game.status && game.status.type && (game.status.type.shortDetail || game.status.type.detail)) || 'Scheduled';
    const leaguePill = showLeaguePill && game.leagueAbbr ? `<span class="league-pill-mini">${game.leagueAbbr}</span>` : '';

    const sorted = [...(comp.competitors || [])].sort((a, b) => (a.order || 999) - (b.order || 999)).slice(0, 3);
    const rowsHtml = sorted.map((c, idx) => {
        const info = getCompetitorDisplay(c);
        const pos = c.order || (idx + 1);
        const scoreVal = c.score && typeof c.score === 'object' ? (c.score.displayValue || '') : (c.score !== undefined ? String(c.score) : '');
        return `
            <div class="card-team-row">
                <div class="card-team-info">
                    <span class="leaderboard-pos">${pos}</span>
                    ${info.logo ? `<img src="${info.logo}" class="card-logo" style="width:22px;height:22px;border-radius:4px;" onerror="this.style.display='none'">` : ''}
                    <span class="card-name" style="font-size:0.94rem;">${info.name}</span>
                </div>
                <span class="card-score" style="font-size:1rem;">${scoreVal}</span>
            </div>
        `;
    }).join('');

    return `
        <div class="game-card" style="cursor: default;">
            <div class="card-header">
                <span class="status ${statusClass}">${leaguePill}${isLive ? '<span class="live-dot"></span>' : ''}${statusText}</span>
            </div>
            <div class="leaderboard-title">${game.shortName || game.name || game.leagueAbbr || 'Event'}</div>
            <div class="card-teams" style="gap: 7px;">
                ${rowsHtml || '<div style="color:#71717a;font-size:0.85rem;">Event scheduled</div>'}
            </div>
        </div>
    `;
}

function renderGamesHTML(events, showLeaguePill = false) {
    const cards = [];

    events.forEach(game => {
        const comps = Array.isArray(game.competitions) ? game.competitions : [];
        if (comps.length === 0) return;

        // Multi-bout events like UFC have multiple 2-fighter competitions under one event
        const isMultiBout = comps.length > 1 && comps.every(c => Array.isArray(c.competitors) && c.competitors.length === 2);
        const compsToRender = isMultiBout ? comps.slice(0, 12) : [comps[0]];

        compsToRender.forEach((comp, cIdx) => {
            if (!comp || !Array.isArray(comp.competitors) || comp.competitors.length === 0) return;

            // Multi-competitor leaderboards (F1, PGA)
            if (comp.competitors.length > 2) {
                cards.push(renderLeaderboardCard(game, comp, showLeaguePill));
                return;
            }

            const away = comp.competitors.find(c => c.homeAway === 'away') || comp.competitors[0];
            const home = comp.competitors.find(c => c.homeAway === 'home') || comp.competitors[1] || away;
            const awayDisp = getCompetitorDisplay(away);
            const homeDisp = getCompetitorDisplay(home);

            const statusObj = (isMultiBout && comp.status) ? comp.status : game.status;
            const state = statusObj && statusObj.type ? statusObj.type.state : 'pre';
            const isLive = state === 'in';
            const isPre = state === 'pre';
            const isPost = state === 'post';
            const statusClass = isLive ? 'live' : state;
            const broadcastName = comp.broadcasts && comp.broadcasts.length > 0
                ? (comp.broadcasts[0].names ? comp.broadcasts[0].names[0] : (comp.broadcasts[0].media ? comp.broadcasts[0].media.shortName : ''))
                : '';

            const awayScoreRaw = away.score && typeof away.score === 'object' ? away.score.displayValue : away.score;
            const homeScoreRaw = home.score && typeof home.score === 'object' ? home.score.displayValue : home.score;
            const awayNum = Number(awayScoreRaw);
            const homeNum = Number(homeScoreRaw);
            const awayDim = isPost && ((home.winner && !away.winner) || (!isNaN(awayNum) && !isNaN(homeNum) && awayNum < homeNum)) ? 'dimmed' : '';
            const homeDim = isPost && ((away.winner && !home.winner) || (!isNaN(awayNum) && !isNaN(homeNum) && homeNum < awayNum)) ? 'dimmed' : '';

            const awayScoreText = isPre ? '' : (awayScoreRaw !== undefined ? awayScoreRaw : '');
            const homeScoreText = isPre ? '' : (homeScoreRaw !== undefined ? homeScoreRaw : '');

            const cacheKey = isMultiBout ? `${game.id}_${cIdx}` : String(game.id);
            const cachedEntry = isMultiBout ? Object.assign({}, game, { competitions: [comp], status: statusObj }) : game;
            eventCacheById.set(cacheKey, cachedEntry);

            const safeId = String(cacheKey).replace(/'/g, "\\'");
            const safeLeague = String(game.leagueKey || currentLeague).replace(/'/g, "\\'");
            const safeSport = String(game.sportSlug || '').replace(/'/g, "\\'");
            const safeSlug = String(game.leagueSlug || '').replace(/'/g, "\\'");
            const leaguePill = showLeaguePill && game.leagueAbbr
                ? `<span class="league-pill-mini">${game.leagueAbbr}</span>`
                : '';

            cards.push(`
                <div class="game-card" onclick="openFullscreen('${safeLeague}', '${safeId}', '${safeSport}', '${safeSlug}')">
                    <div class="card-header">
                        <span class="status ${statusClass}">${leaguePill}${isLive ? '<span class="live-dot"></span>' : ''}${(statusObj && statusObj.type && (statusObj.type.shortDetail || statusObj.type.detail)) || 'Scheduled'}</span>
                        ${broadcastName ? `<span class="broadcast-tag">${broadcastName}</span>` : ''}
                    </div>
                    <div class="card-teams">
                        <div class="card-team-row ${awayDim}">
                            <div class="card-team-info">
                                ${awayDisp.logo ? `<img src="${awayDisp.logo}" class="card-logo" onerror="this.style.display='none'">` : ''}
                                <span class="card-name">${awayDisp.name}</span>
                            </div>
                            <span class="card-score">${awayScoreText}</span>
                        </div>
                        <div class="card-team-row ${homeDim}">
                            <div class="card-team-info">
                                ${homeDisp.logo ? `<img src="${homeDisp.logo}" class="card-logo" onerror="this.style.display='none'">` : ''}
                                <span class="card-name">${homeDisp.name}</span>
                            </div>
                            <span class="card-score">${homeScoreText}</span>
                        </div>
                    </div>
                </div>
            `);
        });
    });

    return cards.join('');
}

function renderDynamicSidebarTabs() {
    const container = document.getElementById('dynamic-tabs');
    if (!container) return;

    const entries = Array.from(dynamicLeaguesMap.entries()).filter(([, info]) => info.events && info.events.length > 0);
    if (entries.length === 0) {
        container.innerHTML = '';
        return;
    }

    container.innerHTML = [
        '<div class="tab-section-label">Also Live</div>',
        ...entries.map(([key, info]) => {
            const isActive = currentDynamicKey === key;
            const safeKey = key.replace(/'/g, "\\'");
            const label = info.abbr || info.name || key;
            return `
                <button class="tab-btn ${isActive ? 'active' : ''}" data-dyn-key="${key}" onclick="switchDynamicTab('${safeKey}')">
                    <svg class="tab-logo" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"></circle><path d="M12 3v18M3 12h18"></path></svg>
                    ${label}
                </button>
            `;
        })
    ].join('');
}

async function fetchHeaderGames() {
    try {
        const res = await fetch('https://site.api.espn.com/apis/v2/scoreboard/header');
        if (!res.ok) return [];
        const data = await res.json();
        const headerEvents = [];
        dynamicLeaguesMap.clear();

        (data.sports || []).forEach(s => {
            const sportSlug = s.slug || s.name || '';
            (s.leagues || []).forEach(l => {
                const leagueSlug = l.slug || '';
                const abbr = l.abbreviation || l.shortName || l.name || 'SPORTS';
                const fullName = l.name || l.shortName || abbr;
                const leagueEvents = [];

                (l.events || []).forEach(ev => {
                    if (!ev.competitors || ev.competitors.length < 2) return;
                    const normalized = normalizeHeaderEvent(ev, sportSlug, leagueSlug, abbr);
                    headerEvents.push(normalized);
                    leagueEvents.push(normalized);
                });

                const slugKey = `${sportSlug}/${leagueSlug}`;
                if (!STATIC_SLUGS.has(slugKey) && leagueEvents.length > 0) {
                    leagueEvents.sort((a, b) => {
                        const aLive = a.status.type.state === 'in' ? 1 : 0;
                        const bLive = b.status.type.state === 'in' ? 1 : 0;
                        if (aLive !== bLive) return bLive - aLive;
                        return new Date(a.date) - new Date(b.date);
                    });
                    dynamicLeaguesMap.set(slugKey, {
                        abbr,
                        name: fullName,
                        sportSlug,
                        leagueSlug,
                        events: leagueEvents
                    });
                }
            });
        });

        renderDynamicSidebarTabs();
        return headerEvents;
    } catch (e) {
        return [];
    }
}

async function fetchLeague(leagueKey, containerId) {
    const lg = LEAGUE_BY_KEY.get(leagueKey);
    const container = document.getElementById(containerId);
    if (!lg || !container) return;

    try {
        const res = await fetch(getScoreboardUrl(lg));
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();

        if (!data.events || data.events.length === 0) {
            container.innerHTML = `<div class="empty-state">No ${lg.title} games scheduled today.</div>`;
            return;
        }

        const sortedEvents = data.events.sort((a, b) => {
            const aLive = (a.status && a.status.type && a.status.type.state === 'in') ? 1 : 0;
            const bLive = (b.status && b.status.type && b.status.type.state === 'in') ? 1 : 0;
            if (aLive !== bLive) return bLive - aLive;
            return new Date(a.date) - new Date(b.date);
        });
        sortedEvents.forEach(e => {
            e.leagueKey = lg.key;
            e.sportSlug = lg.sport;
            e.leagueSlug = lg.league;
            e.leagueAbbr = lg.abbr;
        });
        const html = renderGamesHTML(sortedEvents, false);
        container.innerHTML = html || `<div class="empty-state">No ${lg.title} games scheduled today.</div>`;
    } catch (err) {
        console.error(err);
        container.innerHTML = `<div class="empty-state">Could not load ${lg.title} scores.</div>`;
    }
}

async function fetchAllGames(containerId) {
    try {
        const container = document.getElementById(containerId);
        const todayLeagues = ALL_LEAGUES.filter(l => l.inToday);

        const [leagueResults, headerEvents] = await Promise.all([
            Promise.all(
                todayLeagues.map(lg =>
                    fetch(getScoreboardUrl(lg))
                        .then(r => (r.ok ? r.json() : { events: [] }))
                        .then(d => ({ lg, events: d.events || [] }))
                        .catch(() => ({ lg, events: [] }))
                )
            ),
            fetchHeaderGames()
        ]);

        const seenIds = new Set();
        const allEvents = [];

        leagueResults.forEach(({ lg, events }) => {
            events.forEach(e => {
                const idStr = String(e.id);
                if (seenIds.has(idStr)) return;
                seenIds.add(idStr);
                e.leagueKey = lg.key;
                e.sportSlug = lg.sport;
                e.leagueSlug = lg.league;
                e.leagueAbbr = lg.abbr;
                allEvents.push(e);
            });
        });

        headerEvents.forEach(e => {
            const idStr = String(e.id);
            if (seenIds.has(idStr)) return;
            seenIds.add(idStr);
            allEvents.push(e);
        });

        const liveCount = allEvents.filter(e => e.status && e.status.type && e.status.type.state === 'in').length;
        const badge = document.getElementById('live-badge-all');
        if (badge) {
            if (liveCount > 0) {
                badge.style.display = 'flex';
                document.getElementById('live-count-num').innerText = liveCount;
            } else {
                badge.style.display = 'none';
            }
        }

        if (allEvents.length === 0) {
            container.innerHTML = `<div class="empty-state">No games scheduled today.</div>`;
            return;
        }

        allEvents.sort((a, b) => {
            const aLive = (a.status && a.status.type && a.status.type.state === 'in') ? 1 : 0;
            const bLive = (b.status && b.status.type && b.status.type.state === 'in') ? 1 : 0;
            if (aLive !== bLive) return bLive - aLive;
            return new Date(a.date) - new Date(b.date);
        });

        container.innerHTML = renderGamesHTML(allEvents, true);

        if (currentDynamicKey && dynamicLeaguesMap.has(currentDynamicKey)) {
            const listEl = document.getElementById('league-list');
            const info = dynamicLeaguesMap.get(currentDynamicKey);
            if (listEl && info) {
                listEl.innerHTML = info.events.length
                    ? renderGamesHTML(info.events, false)
                    : `<div class="empty-state">No games scheduled today.</div>`;
            }
        }
    } catch (err) {
        console.error('Failed to fetch all games:', err);
    }
}

async function openFullscreen(leagueKey, gameId, sportSlug, leagueSlug) {
    activeFsGameId = gameId;
    const lg = LEAGUE_BY_KEY.get(leagueKey);
    activeFsMeta = {
        leagueKey,
        sportSlug: sportSlug || (lg && lg.sport) || '',
        leagueSlug: leagueSlug || (lg && lg.league) || ''
    };
    document.getElementById('fs-view').classList.add('active');
    await refreshFullscreenData(activeFsMeta);
    clearInterval(fsRefreshInterval);
    fsRefreshInterval = setInterval(() => refreshFullscreenData(activeFsMeta), 15000);
}

function closeFullscreen() {
    activeFsGameId = null;
    activeFsMeta = null;
    document.getElementById('fs-view').classList.remove('active');
    clearInterval(fsRefreshInterval);

    if (currentLeague === 'all' || currentDynamicKey) {
        fetchAllGames('all-list');
    } else {
        fetchLeague(currentLeague, 'league-list');
    }
}

function updateFullscreenWatchButton(comp, fallbackLink) {
    const btn = document.getElementById('fs-watch-btn');
    const labelEl = document.getElementById('fs-watch-label');
    if (!btn) return;

    const allBroadcasts = [];
    if (comp && Array.isArray(comp.broadcasts)) {
        comp.broadcasts.forEach(b => {
            if (Array.isArray(b.names)) allBroadcasts.push(...b.names);
            if (b.media && b.media.shortName) allBroadcasts.push(b.media.shortName);
            if (b.media && b.media.name) allBroadcasts.push(b.media.name);
        });
    }
    if (comp && Array.isArray(comp.geoBroadcasts)) {
        comp.geoBroadcasts.forEach(gb => {
            if (gb.media && gb.media.shortName) allBroadcasts.push(gb.media.shortName);
            if (gb.media && gb.media.name) allBroadcasts.push(gb.media.name);
        });
    }

    const resolved = window.BroadcastServices
        ? window.BroadcastServices.resolveWatchTarget(allBroadcasts, fallbackLink || 'https://www.espn.com', '../')
        : { matched: false, serviceName: 'ESPN', viewerUrl: `../viewer.html?url=${encodeURIComponent(fallbackLink || 'https://www.espn.com')}` };

    btn.href = resolved.viewerUrl;
    if (labelEl) {
        labelEl.textContent = resolved.matched ? `Watch on ${resolved.serviceName}` : 'About Game';
    }
}

function populateFullscreenFromCached(cached) {
    if (!cached || !cached.competitions || !cached.competitions[0]) return;
    const comp = cached.competitions[0];
    const away = comp.competitors.find(c => c.homeAway === 'away') || comp.competitors[0];
    const home = comp.competitors.find(c => c.homeAway === 'home') || comp.competitors[1] || away;
    const awayDisp = getCompetitorDisplay(away);
    const homeDisp = getCompetitorDisplay(home);
    currentDetailedStats = null;

    const awayColor = awayDisp.color ? `#${awayDisp.color}` : '#2b1b1b';
    const homeColor = homeDisp.color ? `#${homeDisp.color}` : '#161622';
    document.getElementById('fs-bg').style.background = `linear-gradient(135deg, ${awayColor} 0%, ${awayColor} 50%, ${homeColor} 50%, ${homeColor} 100%)`;

    const broadcast = comp.broadcasts && comp.broadcasts.length > 0 && comp.broadcasts[0].names ? comp.broadcasts[0].names[0] : '';
    document.getElementById('fs-network').innerText = broadcast;
    const cachedLink = (cached.links && cached.links[0] && cached.links[0].href) || 'https://www.espn.com';
    updateFullscreenWatchButton(comp, cachedLink);

    const statusObj = cached.status;
    const statusEl = document.getElementById('fs-status');
    statusEl.innerText = statusObj && statusObj.type ? statusObj.type.detail : 'SCHEDULED';
    statusEl.style.color = (statusObj && statusObj.type && statusObj.type.state === 'in') ? 'var(--danger-color)' : 'white';

    document.getElementById('fs-away-logo').src = awayDisp.logo || '';
    document.getElementById('fs-away-logo').style.display = awayDisp.logo ? 'block' : 'none';
    document.getElementById('fs-away-name').innerText = awayDisp.abbr || awayDisp.name;
    document.getElementById('fs-away-record').innerText = (away.record && away.record[0] && away.record[0].summary) || (away.records && away.records[0] && away.records[0].summary) || '';
    const awayScoreRaw = away.score && typeof away.score === 'object' ? away.score.displayValue : away.score;
    document.getElementById('fs-away-score').innerText = awayScoreRaw !== '' && awayScoreRaw !== undefined ? awayScoreRaw : '-';

    document.getElementById('fs-home-logo').src = homeDisp.logo || '';
    document.getElementById('fs-home-logo').style.display = homeDisp.logo ? 'block' : 'none';
    document.getElementById('fs-home-name').innerText = homeDisp.abbr || homeDisp.name;
    document.getElementById('fs-home-record').innerText = (home.record && home.record[0] && home.record[0].summary) || (home.records && home.records[0] && home.records[0].summary) || '';
    const homeScoreRaw = home.score && typeof home.score === 'object' ? home.score.displayValue : home.score;
    document.getElementById('fs-home-score').innerText = homeScoreRaw !== '' && homeScoreRaw !== undefined ? homeScoreRaw : '-';

    const d = new Date(comp.date || cached.date);
    document.getElementById('fs-date').innerText = d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
    document.getElementById('fs-venue').innerText = cached.leagueAbbr || 'TBD';
    document.getElementById('fs-odds-container').style.display = 'none';
}

async function refreshFullscreenData(meta) {
    if (!activeFsGameId) return;
    const rawEventId = String(activeFsGameId).split('_')[0];
    try {
        if (!meta || !meta.sportSlug || !meta.leagueSlug) throw new Error('Missing league metadata');
        const url = `https://site.api.espn.com/apis/site/v2/sports/${meta.sportSlug}/${meta.leagueSlug}/summary?event=${rawEventId}`;
        const res = await fetch(url);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();

        const game = data.header || data;
        if (!game.competitions || !game.competitions[0]) throw new Error('No competition data');
        const comp = game.competitions[0];
        const away = comp.competitors.find(c => c.homeAway === 'away') || comp.competitors[0];
        const home = comp.competitors.find(c => c.homeAway === 'home') || comp.competitors[1];
        if (!away || !home) throw new Error('Incomplete competitors');

        const awayDisp = getCompetitorDisplay(away);
        const homeDisp = getCompetitorDisplay(home);

        if (data.boxscore && data.boxscore.teams) {
            currentDetailedStats = {
                awayAbbr: awayDisp.abbr || 'AWAY',
                homeAbbr: homeDisp.abbr || 'HOME',
                stats: data.boxscore.teams
            };
        } else {
            currentDetailedStats = null;
        }

        const awayColor = awayDisp.color ? `#${awayDisp.color}` : '#2b1b1b';
        const homeColor = homeDisp.color ? `#${homeDisp.color}` : '#161622';
        document.getElementById('fs-bg').style.background = `linear-gradient(135deg, ${awayColor} 0%, ${awayColor} 50%, ${homeColor} 50%, ${homeColor} 100%)`;

        const broadcast = comp.broadcasts && comp.broadcasts.length > 0 ? (comp.broadcasts[0].media ? comp.broadcasts[0].media.shortName : (comp.broadcasts[0].names ? comp.broadcasts[0].names[0] : '')) : '';
        document.getElementById('fs-network').innerText = broadcast;
        const summaryLink = (game.links && game.links[0] && game.links[0].href) || (data.header && data.header.links && data.header.links[0] && data.header.links[0].href) || 'https://www.espn.com';
        updateFullscreenWatchButton(comp, summaryLink);

        const statusObj = game.status || comp.status;
        const statusEl = document.getElementById('fs-status');
        statusEl.innerText = statusObj ? statusObj.type.detail : 'SCHEDULED';
        statusEl.style.color = (statusObj && statusObj.type.state === 'in') ? 'var(--danger-color)' : 'white';

        document.getElementById('fs-away-logo').src = awayDisp.logo || '';
        document.getElementById('fs-away-logo').style.display = awayDisp.logo ? 'block' : 'none';
        document.getElementById('fs-away-name').innerText = awayDisp.abbr || awayDisp.name;
        document.getElementById('fs-away-record').innerText = away.record ? away.record[0].summary : '';
        document.getElementById('fs-away-score').innerText = away.score !== undefined ? away.score : '-';

        document.getElementById('fs-home-logo').src = homeDisp.logo || '';
        document.getElementById('fs-home-logo').style.display = homeDisp.logo ? 'block' : 'none';
        document.getElementById('fs-home-name').innerText = homeDisp.abbr || homeDisp.name;
        document.getElementById('fs-home-record').innerText = home.record ? home.record[0].summary : '';
        document.getElementById('fs-home-score').innerText = home.score !== undefined ? home.score : '-';

        const d = new Date(comp.date);
        document.getElementById('fs-date').innerText = d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
        document.getElementById('fs-venue').innerText = data.gameInfo && data.gameInfo.venue ? data.gameInfo.venue.fullName : 'TBD';

        const odds = data.pickcenter && data.pickcenter.length > 0 ? data.pickcenter[0].details : null;
        if (odds) {
            document.getElementById('fs-odds-container').style.display = 'flex';
            document.getElementById('fs-odds').innerText = odds;
        } else {
            document.getElementById('fs-odds-container').style.display = 'none';
        }
    } catch (err) {
        const cached = eventCacheById.get(String(activeFsGameId));
        if (cached) {
            populateFullscreenFromCached(cached);
        } else {
            console.error('Failed to update fullscreen:', err);
        }
    }
}

function openStatsModal() {
    const modal = document.getElementById('stats-modal');
    const body = document.getElementById('modal-stats-body');
    modal.classList.add('active');

    if (!currentDetailedStats || !currentDetailedStats.stats || currentDetailedStats.stats.length < 2) {
        body.innerHTML = '<div style="text-align:center; color:#71717a; padding: 20px; font-size: 0.92rem;">Statistics not available yet.</div>';
        return;
    }

    const team1 = currentDetailedStats.stats[0];
    const team2 = currentDetailedStats.stats[1];

    if (!team1.statistics || !team2.statistics) {
        body.innerHTML = '<div style="text-align:center; color:#71717a; padding: 20px; font-size: 0.92rem;">No statistics recorded.</div>';
        return;
    }

    let html = `
        <div style="display:flex; justify-content:space-between; margin-bottom: 10px; border-bottom: 1px solid rgba(255,255,255,0.08); padding-bottom: 10px;">
            <div style="font-weight:600; font-size:1.05rem; width: 80px; text-align:center; color:#fff;">${currentDetailedStats.awayAbbr}</div>
            <div style="flex:1;"></div>
            <div style="font-weight:600; font-size:1.05rem; width: 80px; text-align:center; color:#fff;">${currentDetailedStats.homeAbbr}</div>
        </div>
    `;

    for (let i = 0; i < team1.statistics.length; i++) {
        let s1 = team1.statistics[i];
        let s2 = team2.statistics.find(s => s.name === s1.name) || { displayValue: '-' };

        html += `
            <div class="stat-row">
                <div class="stat-team-val">${s1.displayValue}</div>
                <div class="stat-label-text">${s1.label || s1.name}</div>
                <div class="stat-team-val">${s2.displayValue}</div>
            </div>
        `;
    }

    body.innerHTML = html;
}

function closeStatsModal(e) {
    if (e && e.target.id !== 'stats-modal') return;
    document.getElementById('stats-modal').classList.remove('active');
}

renderStaticSidebarTabs();
fetchAllGames('all-list');
listRefreshInterval = setInterval(() => {
    if (!activeFsGameId) {
        if (currentLeague === 'all' || currentDynamicKey) {
            fetchAllGames('all-list');
        } else {
            fetchLeague(currentLeague, 'league-list');
        }
    }
}, 45000);
