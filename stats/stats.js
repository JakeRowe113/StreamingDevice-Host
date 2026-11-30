function getTodayFormatted() {
    const d = new Date();
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${year}${month}${day}`;
}

const todayStr = getTodayFormatted();

const apis = {
    nfl: `https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard?dates=${todayStr}`,
    nba: `https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard?dates=${todayStr}`,
    mlb: `https://site.api.espn.com/apis/site/v2/sports/baseball/mlb/scoreboard?dates=${todayStr}`,
    nhl: `https://site.api.espn.com/apis/site/v2/sports/hockey/nhl/scoreboard?dates=${todayStr}`,
    'college-football': `https://site.api.espn.com/apis/site/v2/sports/football/college-football/scoreboard?dates=${todayStr}`
};

let currentLeague = 'all';
let activeFsGameId = null;
let fsRefreshInterval = null;
let listRefreshInterval = null;
let currentDetailedStats = null;

const tabBtns = document.querySelectorAll('.tab-btn');
const views = document.querySelectorAll('.view');

function switchTab(league, targetId) {
    tabBtns.forEach(b => b.classList.remove('active'));
    views.forEach(v => v.classList.remove('active'));

    const btn = document.querySelector(`[data-target="${targetId}"]`);
    if (btn) btn.classList.add('active');
    const view = document.getElementById(targetId);
    if (view) view.classList.add('active');

    currentLeague = league;
    if (league === 'all') {
        fetchAllGames('all-list');
    } else {
        fetchList(league, `${league}-list`);
    }
}

function renderGamesHTML(events) {
    return events.map(game => {
        const comp = game.competitions[0];
        const away = comp.competitors.find(c => c.homeAway === 'away') || comp.competitors[0];
        const home = comp.competitors.find(c => c.homeAway === 'home') || comp.competitors[1];
        const state = game.status.type.state;
        const isLive = state === 'in';
        const isPre = state === 'pre';
        const isPost = state === 'post';
        const statusClass = isLive ? 'live' : state;
        const broadcastName = comp.broadcasts && comp.broadcasts.length > 0 ? (comp.broadcasts[0].names ? comp.broadcasts[0].names[0] : (comp.broadcasts[0].media ? comp.broadcasts[0].media.shortName : '')) : '';

        const awayNum = Number(away.score);
        const homeNum = Number(home.score);
        const awayDim = isPost && !isNaN(awayNum) && !isNaN(homeNum) && awayNum < homeNum ? 'dimmed' : '';
        const homeDim = isPost && !isNaN(awayNum) && !isNaN(homeNum) && homeNum < awayNum ? 'dimmed' : '';

        const awayScoreText = isPre ? '' : (away.score !== undefined ? away.score : '');
        const homeScoreText = isPre ? '' : (home.score !== undefined ? home.score : '');

        return `
            <div class="game-card" onclick="openFullscreen('${game.leagueKey || currentLeague}', '${game.id}')">
                <div class="card-header">
                    <span class="status ${statusClass}">${isLive ? '<span class="live-dot"></span>' : ''}${game.status.type.shortDetail || game.status.type.detail}</span>
                    ${broadcastName ? `<span class="broadcast-tag">${broadcastName}</span>` : ''}
                </div>
                <div class="card-teams">
                    <div class="card-team-row ${awayDim}">
                        <div class="card-team-info">
                            <img src="${away.team.logo || ''}" class="card-logo" onerror="this.style.display='none'">
                            <span class="card-name">${away.team.shortDisplayName || away.team.name}</span>
                        </div>
                        <span class="card-score">${awayScoreText}</span>
                    </div>
                    <div class="card-team-row ${homeDim}">
                        <div class="card-team-info">
                            <img src="${home.team.logo || ''}" class="card-logo" onerror="this.style.display='none'">
                            <span class="card-name">${home.team.shortDisplayName || home.team.name}</span>
                        </div>
                        <span class="card-score">${homeScoreText}</span>
                    </div>
                </div>
            </div>
        `;
    }).join('');
}

async function fetchList(league, containerId) {
    try {
        const res = await fetch(apis[league]);
        const data = await res.json();
        const container = document.getElementById(containerId);

        if (!data.events || data.events.length === 0) {
            container.innerHTML = `<div class="empty-state">No games scheduled today.</div>`;
            return;
        }

        const sortedEvents = data.events.sort((a, b) => new Date(a.date) - new Date(b.date));
        sortedEvents.forEach(e => e.leagueKey = league);
        container.innerHTML = renderGamesHTML(sortedEvents);
    } catch (err) {
        console.error(err);
        const container = document.getElementById(containerId);
        if (container) container.innerHTML = `<div class="empty-state">Could not load scores.</div>`;
    }
}

async function fetchAllGames(containerId) {
    try {
        const container = document.getElementById(containerId);
        const results = await Promise.all(
            Object.keys(apis).map(key =>
                fetch(apis[key])
                    .then(r => r.json())
                    .then(d => ({ leagueKey: key, events: d.events || [] }))
                    .catch(() => ({ leagueKey: key, events: [] }))
            )
        );

        let allEvents = [];
        results.forEach(res => {
            res.events.forEach(e => {
                e.leagueKey = res.leagueKey;
                allEvents.push(e);
            });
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

        // Sort: Live games first, then by date
        allEvents.sort((a, b) => {
            const aLive = a.status.type.state === 'in' ? 1 : 0;
            const bLive = b.status.type.state === 'in' ? 1 : 0;
            if (aLive !== bLive) return bLive - aLive;
            return new Date(a.date) - new Date(b.date);
        });

        container.innerHTML = renderGamesHTML(allEvents);
    } catch (err) {
        console.error('Failed to fetch all games:', err);
    }
}

async function openFullscreen(league, gameId) {
    activeFsGameId = gameId;
    if (league === 'all') league = 'nfl';
    document.getElementById('fs-view').classList.add('active');
    await refreshFullscreenData(league);
    clearInterval(fsRefreshInterval);
    fsRefreshInterval = setInterval(() => refreshFullscreenData(league), 15000);
}

function closeFullscreen() {
    activeFsGameId = null;
    document.getElementById('fs-view').classList.remove('active');
    clearInterval(fsRefreshInterval);

    if (currentLeague === 'all') {
        fetchAllGames('all-list');
    } else {
        fetchList(currentLeague, `${currentLeague}-list`);
    }
}

async function refreshFullscreenData(leagueToUse) {
    if (!activeFsGameId) return;
    try {
        const targetLeague = leagueToUse || currentLeague;
        const baseApi = apis[targetLeague === 'all' ? 'nfl' : targetLeague] || apis.nfl;
        const baseUrl = baseApi.split('?')[0];
        const url = baseUrl.replace('/scoreboard', `/summary?event=${activeFsGameId}`);
        const res = await fetch(url);
        const data = await res.json();

        const game = data.header || data;
        const comp = game.competitions[0];
        const away = comp.competitors.find(c => c.homeAway === 'away') || comp.competitors[0];
        const home = comp.competitors.find(c => c.homeAway === 'home') || comp.competitors[1];

        if (data.boxscore && data.boxscore.teams) {
            currentDetailedStats = {
                awayAbbr: away.team.abbreviation || 'AWAY',
                homeAbbr: home.team.abbreviation || 'HOME',
                stats: data.boxscore.teams
            };
        } else {
            currentDetailedStats = null;
        }

        const awayColor = away.team.color ? `#${away.team.color}` : '#2b1b1b';
        const homeColor = home.team.color ? `#${home.team.color}` : '#161622';
        document.getElementById('fs-bg').style.background = `linear-gradient(135deg, ${awayColor} 0%, ${awayColor} 50%, ${homeColor} 50%, ${homeColor} 100%)`;

        const broadcast = comp.broadcasts && comp.broadcasts.length > 0 ? (comp.broadcasts[0].media ? comp.broadcasts[0].media.shortName : (comp.broadcasts[0].names ? comp.broadcasts[0].names[0] : '')) : '';
        document.getElementById('fs-network').innerText = broadcast;

        const statusObj = game.status || comp.status;
        const statusEl = document.getElementById('fs-status');
        statusEl.innerText = statusObj ? statusObj.type.detail : 'SCHEDULED';
        statusEl.style.color = (statusObj && statusObj.type.state === 'in') ? 'var(--danger-color)' : 'white';

        document.getElementById('fs-away-logo').src = away.team.logos ? away.team.logos[0].href : (away.team.logo || '');
        document.getElementById('fs-away-logo').style.display = 'block';
        document.getElementById('fs-away-name').innerText = away.team.abbreviation || away.team.shortDisplayName;
        document.getElementById('fs-away-record').innerText = away.record ? away.record[0].summary : '';
        document.getElementById('fs-away-score').innerText = away.score !== undefined ? away.score : '-';

        document.getElementById('fs-home-logo').src = home.team.logos ? home.team.logos[0].href : (home.team.logo || '');
        document.getElementById('fs-home-logo').style.display = 'block';
        document.getElementById('fs-home-name').innerText = home.team.abbreviation || home.team.shortDisplayName;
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
        console.error('Failed to update fullscreen:', err);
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

fetchAllGames('all-list');
listRefreshInterval = setInterval(() => {
    if (!activeFsGameId) {
        if (currentLeague === 'all') {
            fetchAllGames('all-list');
        } else {
            fetchList(currentLeague, `${currentLeague}-list`);
        }
    }
}, 45000);
