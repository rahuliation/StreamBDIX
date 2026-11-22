// StreamBDIX - By Corpse
const { extractQuality, titlesMatch, normalize, extractYear, axios } = require('./utils');

const SOURCE_NAME = 'InfoBase';
const BASE_URL = 'http://103.225.94.27/mediaserver';
const API_URL = `${BASE_URL}/index.php/wp-json/wp/v2`;

const baseHeaders = {
    'Accept-Language': 'en-US,en;q=0.9',
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
};

function decodeHtml(str) {
    if (!str) return '';
    return str
        .replace(/&amp;/g, '&')
        .replace(/&#038;/g, '&')
        .replace(/&quot;/g, '"')
        .replace(/&#8217;/g, "'")
        .replace(/&#8216;/g, "'")
        .replace(/&#8220;/g, '"')
        .replace(/&#8221;/g, '"')
        .replace(/&#039;/g, "'")
        .replace(/&apos;/g, "'")
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&nbsp;/g, ' ');
}

function cleanQuery(query) {
    return (query || '')
        .replace(/[^a-zA-Z0-9 ]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function scoreCandidate(candidateTitle, metaName, candidateYear, metaYear) {
    let score = 0;
    const cTitle = normalize(candidateTitle);
    const mTitle = normalize(metaName);

    if (cTitle === mTitle) score += 60;
    else if (cTitle.startsWith(mTitle) || mTitle.startsWith(cTitle)) score += 30;
    else score += 10;

    if (metaYear && candidateYear) {
        const diff = Math.abs(parseInt(candidateYear, 10) - parseInt(metaYear, 10));
        if (diff === 0) score += 50;
        else if (diff === 1) score += 25;
        else if (diff > 2) score -= 40;
    }
    return score;
}

function extractStreamsFromHtml(html) {
    const streams = [];
    const dsMatch = html.match(/data-settings=([\"\'])([\s\S]*?)\1/);
    if (dsMatch) {
        try {
            const raw = dsMatch[2].replace(/&quot;/g, '"').replace(/&#038;/g, '&');
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed.sources)) {
                for (const s of parsed.sources) {
                    if (s && s.src) streams.push(s.src);
                }
            }
        } catch {}
    }
    if (streams.length === 0) {
        const sm = html.match(/<source[^>]+src=([\"\'])([^\"\']+)\1/i);
        if (sm) streams.push(sm[2]);
    }
    if (streams.length === 0) {
        const mm = html.match(/http:\/\/103\.225\.94\.27\/Infobase\/[^\s\"\'\<\>]+(?:\.mp4|\.mkv|\.m3u8)/i);
        if (mm) streams.push(mm[0]);
    }
    return streams;
}

function parseSourceList(html, mainUrl) {
    const items = [];
    const listMatch = html.match(/<ul[^>]*class=[\"\'][^\"\']*source-list[^\"\']*[\"\'][^>]*>([\s\S]*?)<\/ul>/i);
    if (!listMatch) return items;
    const linkMatches = [...listMatch[1].matchAll(/<a[^>]+href=[\"\']([^\"\']+)[\"\'][^>]*>([\s\S]*?)<\/a>/gi)];
    for (const m of linkMatches) {
        const rawHref = m[1];
        const fullHref = rawHref.startsWith('http') ? rawHref : new URL(rawHref, mainUrl).href;
        const labelMatch = m[2].match(/class=[\"\'][^\"\']*source-label[^\"\']*[\"\'][^>]*>([\s\S]*?)<\/span>/i);
        const label = (labelMatch ? labelMatch[1] : m[2]).replace(/<[^>]+>/g, '').trim();
        const idxMatch = fullHref.match(/source_index=(\d+)/);
        const sourceIndex = idxMatch ? parseInt(idxMatch[1], 10) : 0;
        items.push({ url: fullHref, label, sourceIndex });
    }
    return items;
}

function findEpisodeInList(items, s, e) {
    if (!items.length) return null;
    // 1. Try explicit SxxExx or Episode xx
    for (const item of items) {
        const clean = item.label.toLowerCase();
        const m = clean.match(/(?:s\d+\s*)?(?:e|ep|episode)\s*0*(\d+)\b/i) || clean.match(/\b0*(\d+)\b/);
        if (m && parseInt(m[1], 10) === e) {
            return item;
        }
    }
    // 2. Positional: item at index e - 1 (e.g. Episode 1 = item 0, Episode 2 = item 1)
    const candidate = items[e - 1];
    if (candidate) {
        const clean = candidate.label.toLowerCase();
        const m = clean.match(/(?:s\d+\s*)?(?:e|ep|episode)\s*0*(\d+)\b/i) || clean.match(/\b0*(\d+)\b/);
        if (!m || parseInt(m[1], 10) === e) {
            return candidate;
        }
    }
    return null;
}

function matchSingleEpisodePost(title, s, e) {
    const pattern = new RegExp(`(?:s0*${s}|season\\s*0*${s})[\\s\\.:_-]*(?:e|ep|episode)\\s*0*${e}\\b`, 'i');
    return pattern.test(title);
}

function extractSeasonFromText(text) {
    const m = text.match(/\b(?:season|s)\s*0*(\d+)\b/i);
    return m ? parseInt(m[1], 10) : null;
}

async function searchVideos(query) {
    if (!query) return [];
    try {
        const res = await axios.get(`${API_URL}/video`, {
            params: { search: query, per_page: 30 },
            headers: baseHeaders,
            timeout: 6000
        });
        return Array.isArray(res.data) ? res.data : [];
    } catch {
        return [];
    }
}

async function getMovieStreams(meta) {
    const name = meta.name;
    const clean = cleanQuery(name);
    let posts = await searchVideos(clean);
    if (!posts.length && clean !== name) {
        posts = await searchVideos(name);
    }
    if (!posts.length) return [];

    const matches = posts
        .filter(p => {
            const title = decodeHtml(p.title?.rendered || '');
            if (!titlesMatch(title, name)) return false;
            if (meta.year) {
                const pYear = extractYear(title);
                if (pYear && Math.abs(pYear - parseInt(meta.year, 10)) > 1) return false;
            }
            return true;
        })
        .sort((a, b) => {
            const tA = decodeHtml(a.title?.rendered || '');
            const tB = decodeHtml(b.title?.rendered || '');
            return scoreCandidate(tB, name, extractYear(tB), meta.year) -
                   scoreCandidate(tA, name, extractYear(tA), meta.year);
        });

    if (!matches.length) return [];

    const streams = [];
    const seen = new Set();

    for (const post of matches.slice(0, 3)) {
        try {
            const res = await axios.get(post.link, { headers: baseHeaders, timeout: 6000 });
            const urls = extractStreamsFromHtml(res.data);
            const postTitle = decodeHtml(post.title?.rendered || '');
            for (const streamUrl of urls) {
                if (seen.has(streamUrl)) continue;
                seen.add(streamUrl);
                const quality = extractQuality(streamUrl) !== 'Unknown'
                    ? extractQuality(streamUrl)
                    : extractQuality(postTitle);
                streams.push({
                    name: SOURCE_NAME,
                    title: quality,
                    url: streamUrl
                });
            }
        } catch {}
    }
    return streams;
}

async function getSeriesStreams(meta, season, episode) {
    const name = meta.name;
    const clean = cleanQuery(name);
    let posts = await searchVideos(clean);
    if (!posts.length && clean !== name) {
        posts = await searchVideos(name);
    }
    if (!posts.length) return [];

    const matchingPosts = posts.filter(p => {
        const title = decodeHtml(p.title?.rendered || '');
        return titlesMatch(title, name);
    });

    const streams = [];
    const seen = new Set();

    // 1. Direct single-episode post (e.g. Loki S02E05, House of the Dragon S02E01)
    const singleMatch = matchingPosts.find(p => {
        const title = decodeHtml(p.title?.rendered || '');
        return matchSingleEpisodePost(title, season, episode);
    });

    if (singleMatch) {
        try {
            const pageRes = await axios.get(singleMatch.link, { headers: baseHeaders, timeout: 6000 });
            const urls = extractStreamsFromHtml(pageRes.data);
            const postTitle = decodeHtml(singleMatch.title?.rendered || '');
            for (const u of urls) {
                if (!seen.has(u)) {
                    seen.add(u);
                    const quality = extractQuality(u) !== 'Unknown'
                        ? extractQuality(u)
                        : extractQuality(postTitle);
                    streams.push({ name: SOURCE_NAME, title: quality, url: u });
                }
            }
            if (streams.length > 0) return streams;
        } catch {}
    }

    // 2. Multi-episode season posts
    for (const post of matchingPosts) {
        const title = decodeHtml(post.title?.rendered || '');
        const postSeason = extractSeasonFromText(title);
        if (postSeason && postSeason !== season) continue;

        try {
            const pageRes = await axios.get(post.link, { headers: baseHeaders, timeout: 6000 });
            const items = parseSourceList(pageRes.data, post.link);
            if (!items.length) {
                // Check if single video URL in data-settings matches season & episode
                const urls = extractStreamsFromHtml(pageRes.data);
                for (const u of urls) {
                    const decodedUrl = decodeURIComponent(u);
                    if (matchSingleEpisodePost(decodedUrl, season, episode) && !seen.has(u)) {
                        seen.add(u);
                        const quality = extractQuality(u) !== 'Unknown'
                            ? extractQuality(u)
                            : extractQuality(title);
                        streams.push({ name: SOURCE_NAME, title: quality, url: u });
                    }
                }
                continue;
            }

            const targetItem = findEpisodeInList(items, season, episode);
            if (targetItem) {
                let targetHtml = pageRes.data;
                if (targetItem.sourceIndex > 0) {
                    const targetRes = await axios.get(targetItem.url, { headers: baseHeaders, timeout: 6000 });
                    targetHtml = targetRes.data;
                }
                const urls = extractStreamsFromHtml(targetHtml);
                for (const u of urls) {
                    if (!seen.has(u)) {
                        seen.add(u);
                        const quality = extractQuality(u) !== 'Unknown'
                            ? extractQuality(u)
                            : (extractQuality(targetItem.label) !== 'Unknown'
                                ? extractQuality(targetItem.label)
                                : extractQuality(title));
                        streams.push({ name: SOURCE_NAME, title: quality, url: u });
                    }
                }
                if (streams.length > 0) break;
            }
        } catch {}
    }

    return streams;
}

module.exports = {
    name: SOURCE_NAME,
    types: ['movie', 'series'],

    async getStreams(type, meta, season, episode) {
        if (!meta || !meta.name) return [];

        if (type === 'movie') {
            return await getMovieStreams(meta);
        } else {
            return await getSeriesStreams(meta, season, episode);
        }
    }
};
