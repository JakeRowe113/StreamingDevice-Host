/**
 * stats/broadcast-services.js
 * Editable database mapping sports broadcast / streaming labels (from ESPN)
 * to direct streaming service URLs for "Watch Now" buttons across Home & Stats.
 *
 * Order matters: dedicated streaming apps are listed before linear TV networks
 * so multi-broadcast games like "NBC, Peacock" or "CBS, Paramount+" resolve
 * directly to the streaming service.
 */
(function () {
    'use strict';

    const BROADCAST_SERVICES = [
        // --- Dedicated Streaming Services (checked first) ---
        {
            id: 'espn_plus',
            name: 'ESPN+',
            url: 'https://www.espn.com/watch/',
            patterns: [/\bespn\s*\+/i, /\bespnplus\b/i]
        },
        {
            id: 'peacock',
            name: 'Peacock',
            url: 'https://www.peacocktv.com/sports',
            patterns: [/\bpeacock\b/i]
        },
        {
            id: 'paramount_plus',
            name: 'Paramount+',
            url: 'https://www.paramountplus.com/shows/sports/',
            patterns: [/\bparamount\s*\+/i, /\bparamountplus\b/i]
        },
        {
            id: 'prime_video',
            name: 'Prime Video',
            url: 'https://www.amazon.com/gp/video/sports',
            patterns: [/\bprime\s*video\b/i, /\bamazon\s*prime\b/i, /\bamazon\b/i]
        },
        {
            id: 'apple_tv',
            name: 'Apple TV+',
            url: 'https://tv.apple.com/sports',
            patterns: [/\bapple\s*tv\+?\b/i, /\bmls\s*season\s*pass\b/i]
        },
        {
            id: 'max',
            name: 'Max',
            url: 'https://play.max.com/sports',
            patterns: [/\bhbo\s*max\b/i, /\bmax\b/i]
        },
        {
            id: 'hulu',
            name: 'Hulu',
            url: 'https://www.hulu.com/hub/sports',
            patterns: [/\bhulu\b/i]
        },
        {
            id: 'disney_plus',
            name: 'Disney+',
            url: 'https://www.disneyplus.com',
            patterns: [/\bdisney\s*\+/i, /\bdisneyplus\b/i]
        },
        {
            id: 'youtube_tv',
            name: 'YouTube TV',
            url: 'https://tv.youtube.com',
            patterns: [/\byoutube\s*tv\b/i, /\bsunday\s*ticket\b/i]
        },
        {
            id: 'youtube',
            name: 'YouTube',
            url: 'https://www.youtube.com/tv',
            ua: 'tv',
            patterns: [/\byoutube\b/i]
        },
        {
            id: 'netflix',
            name: 'Netflix',
            url: 'https://www.netflix.com',
            patterns: [/\bnetflix\b/i]
        },
        {
            id: 'dazn',
            name: 'DAZN',
            url: 'https://www.dazn.com',
            patterns: [/\bdazn\b/i]
        },
        {
            id: 'fubo',
            name: 'Fubo',
            url: 'https://www.fubo.tv',
            patterns: [/\bfubo\b/i]
        },
        {
            id: 'vix',
            name: 'ViX',
            url: 'https://vix.com',
            patterns: [/\bvix\+?\b/i]
        },
        {
            id: 'mlb_tv',
            name: 'MLB.TV',
            url: 'https://www.mlb.com/tv',
            patterns: [/\bmlb\.?\s*tv\b/i]
        },
        {
            id: 'nba_league_pass',
            name: 'NBA League Pass',
            url: 'https://www.nba.com/watch',
            patterns: [/\bnba\s*league\s*pass\b/i, /\bnba\s*tv\b/i]
        },
        {
            id: 'nfl_plus',
            name: 'NFL+',
            url: 'https://www.nfl.com/plus/',
            patterns: [/\bnfl\s*\+/i, /\bnfl\s*network\b/i, /\bnfln\b/i]
        },
        {
            id: 'b1g_plus',
            name: 'B1G+',
            url: 'https://www.bigtenplus.com',
            patterns: [/\bb1g\s*\+/i, /\bbig\s*ten\s*\+/i, /\bbig\s*ten\s*plus\b/i]
        },
        {
            id: 'f1_tv',
            name: 'F1 TV',
            url: 'https://f1tv.formula1.com',
            patterns: [/\bf1\s*tv\b/i]
        },
        {
            id: 'tennis_channel',
            name: 'Tennis Channel',
            url: 'https://www.tennischannel.com',
            patterns: [/\btennis\s*channel\b/i]
        },
        {
            id: 'fan_duel',
            name: 'FanDuel Sports',
            url: 'https://fanduelsportsnetwork.com',
            patterns: [/\bfanduel\b/i, /\bbally\s*sports\b/i]
        },
        {
            id: 'nesn',
            name: 'NESN 360',
            url: 'https://nesn.com/watch/',
            patterns: [/\bnesn\b/i]
        },
        {
            id: 'mnmt',
            name: 'Monumental Sports',
            url: 'https://www.monumentalsportsnetwork.com',
            patterns: [/\bmnmt\s*2?\b/i, /\bmonumental(\s*sports)?\b/i]
        },
        {
            id: 'yes_network',
            name: 'Gotham Sports',
            url: 'https://www.gothamsports.com',
            patterns: [/\byes\s*network\b/i, /\bmsg\b/i, /\bgotham\s*sports\b/i]
        },

        // --- Linear / Network Streaming Portals (fallback if no dedicated streamer matched) ---
        {
            id: 'espn_watch',
            name: 'ESPN',
            url: 'https://www.espn.com/watch/',
            patterns: [/\bespn\s*2\b/i, /\bespnu\b/i, /\bespn\s*news\b/i, /\bespn\s*deportes\b/i, /\bsec\s*network\b/i, /\bsecn\b/i, /\bacc\s*network\b/i, /\baccn\b/i, /\bespn\b/i, /\babc\b/i]
        },
        {
            id: 'fox_sports',
            name: 'FOX One',
            url: 'https://www.fox.com',
            patterns: [/\bfox\s*sports\b/i, /\bfs1\b/i, /\bfs2\b/i, /\bbtn\b/i, /\bb1g\b/i, /\bbig\s*ten\s*network\b/i, /\bfox\b/i]
        },
        {
            id: 'nbc_sports',
            name: 'NBC Sports',
            url: 'https://www.nbcsports.com/live',
            patterns: [/\bnbc\s*sports\b/i, /\busa\s*network\b/i, /\busa\b/i, /\bgolf\s*channel\b/i, /\btelemundo\b/i, /\buniverso\b/i, /\bnbc\b/i]
        },
        {
            id: 'cbs_sports',
            name: 'CBS Sports',
            url: 'https://www.cbssports.com/live/',
            patterns: [/\bcbs\s*sports\b/i, /\bcbssn\b/i, /\bcbs\b/i]
        },
        {
            id: 'tnt_sports',
            name: 'Max / TNT Sports',
            url: 'https://play.max.com/sports',
            patterns: [/\btnt\b/i, /\btbs\b/i, /\btrutv\b/i]
        },
        {
            id: 'tudn',
            name: 'TUDN',
            url: 'https://www.tudn.com',
            patterns: [/\btudn\b/i, /\bunivision\b/i, /\bunimas\b/i]
        },
        {
            id: 'cw',
            name: 'The CW',
            url: 'https://www.cwtv.com',
            patterns: [/\bthe\s*cw\b/i, /\bcw\b/i]
        }
    ];

    function normalizeBroadcastList(input) {
        if (!input) return [];
        if (Array.isArray(input)) {
            return input.flatMap(item => normalizeBroadcastList(item));
        }
        if (typeof input === 'object') {
            const out = [];
            if (Array.isArray(input.names)) out.push(...input.names);
            if (input.media && input.media.shortName) out.push(input.media.shortName);
            if (input.media && input.media.name) out.push(input.media.name);
            if (input.name) out.push(input.name);
            if (input.shortName) out.push(input.shortName);
            return out.filter(Boolean).map(String);
        }
        return String(input)
            .split(/[,/|•]+/)
            .map(s => s.trim())
            .filter(Boolean);
    }

    function findBroadcastService(broadcastInput) {
        const tokens = normalizeBroadcastList(broadcastInput);
        if (tokens.length === 0) return null;

        for (const service of BROADCAST_SERVICES) {
            for (const token of tokens) {
                if (service.patterns.some(re => re.test(token))) {
                    return service;
                }
            }
        }
        return null;
    }

    function buildViewerHref(targetUrl, viewerPrefix = '', ua = '') {
        const uaParam = ua ? `&ua=${encodeURIComponent(ua)}` : '';
        return `${viewerPrefix}viewer.html?url=${encodeURIComponent(targetUrl)}${uaParam}`;
    }

    function resolveWatchTarget(broadcastInput, fallbackUrl = 'https://www.espn.com', viewerPrefix = '') {
        const svc = findBroadcastService(broadcastInput);
        if (svc) {
            return {
                matched: true,
                id: svc.id,
                serviceName: svc.name,
                targetUrl: svc.url,
                viewerUrl: buildViewerHref(svc.url, viewerPrefix, svc.ua || '')
            };
        }
        const safeFallback = fallbackUrl || 'https://www.espn.com';
        return {
            matched: false,
            id: 'espn_fallback',
            serviceName: 'ESPN',
            targetUrl: safeFallback,
            viewerUrl: buildViewerHref(safeFallback, viewerPrefix)
        };
    }

    window.BroadcastServices = {
        DATABASE: BROADCAST_SERVICES,
        normalizeBroadcastList,
        findBroadcastService,
        resolveWatchTarget
    };
})();
