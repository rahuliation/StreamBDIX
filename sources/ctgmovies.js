// StreamBDIX - By Corpse
const { extractQuality, titlesMatch, normalize, axios } = require('./utils');

const SOURCE_NAME = 'CTGMovies';
const API_BASE = 'https://cockpit.ctgmovies.com/api/v1';

let cachedToken = null;
let tokenExpiresAt = 0;

const baseHeaders = {
    'Accept': 'application/json',
    'Origin': 'https://ctgmovies.com',
    'Referer': 'https://ctgmovies.com/',
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
};

async function getAuthToken() {
    if (cachedToken && Date.now() < tokenExpiresAt) {
        return cachedToken;
    }
    const email = process.env.CTGMOVIES_EMAIL || 'xyz1234@gmail.com';
    const password = process.env.CTGMOVIES_PASSWORD || 'xyz1234';

    try {
        const res = await axios.post(`${API_BASE}/auth/login`, { email, password }, {
            headers: {
                ...baseHeaders,
                'Content-Type': 'application/json'
            },
            timeout: 6000
        });
        if (res.data?.token) {
            cachedToken = res.data.token;
            // Token expires in ~30 days, cache for 24 hours safely
            tokenExpiresAt = Date.now() + 24 * 3600 * 1000;
            return cachedToken;
        }
    } catch {
        // Fallback or login failure
    }
    return null;
}

// Direct non-authenticating request first; authenticate on 401/403
async function requestApi(endpoint, config = {}) {
    const url = endpoint.startsWith('http') ? endpoint : `${API_BASE}${endpoint}`;

    try {
        return await axios.get(url, {
            ...config,
            headers: { ...baseHeaders, ...(config.headers || {}) },
            timeout: 6000
        });
    } catch (err) {
        if (err.response && (err.response.status === 401 || err.response.status === 403)) {
            const token = await getAuthToken();
            if (token) {
                return await axios.get(url, {
                    ...config,
                    headers: {
                        ...baseHeaders,
                        ...(config.headers || {}),
                        'Authorization': `Bearer ${token}`
                    },
                    timeout: 6000
                });
            }
        }
        throw err;
    }
}

async function searchMovies(query) {
    try {
        const res = await requestApi('/movies', { params: { search: query } });
        const list = res.data?.movies || [];
        return list.filter(m => !m.is_tv_show);
    } catch {
        return [];
    }
}

async function searchSeries(query) {
    try {
        const res = await requestApi('/tv', { params: { search: query } });
        if (Array.isArray(res.data)) return res.data;
        if (Array.isArray(res.data?.series)) return res.data.series;
        return [];
    } catch {
        return [];
    }
}

function scoreCandidate(candidate, meta) {
    let score = 0;
    const cTitle = normalize(candidate.title || candidate.name);
    const mTitle = normalize(meta.name);

    if (cTitle === mTitle) score += 60;
    else if (cTitle.startsWith(mTitle) || mTitle.startsWith(cTitle)) score += 30;
    else score += 10;

    const candYear = candidate.year || (candidate.release_date || candidate.first_air_date
        ? parseInt(String(candidate.release_date || candidate.first_air_date).slice(0, 4))
        : null);

    if (meta.year && candYear) {
        const diff = Math.abs(parseInt(candYear) - parseInt(meta.year));
        if (diff === 0) score += 50;
        else if (diff === 1) score += 25;
        else if (diff > 2) score -= 40;
    }
    return score;
}

function formatQuality(link) {
    let q = extractQuality(link.url || '');
    if (q === 'Unknown' && link.quality) {
        q = extractQuality(link.quality);
        if (q === 'Unknown') q = link.quality;
    }
    return q || 'Unknown';
}

module.exports = {
    name: SOURCE_NAME,
    types: ['movie', 'series'],

    async getStreams(type, meta, season, episode) {
        if (!meta || !meta.name) return [];

        if (type === 'movie') {
            const results = await searchMovies(meta.name);
            if (!results.length) return [];

            const candidates = results
                .filter(m => titlesMatch(m.title, meta.name))
                .sort((a, b) => scoreCandidate(b, meta) - scoreCandidate(a, meta));

            if (!candidates.length) return [];

            const streams = [];
            const seenUrls = new Set();
            const topCandidates = candidates.slice(0, 3);

            for (const candidate of topCandidates) {
                try {
                    const detail = await requestApi(`/movies/${candidate.id}`);
                    const links = detail.data?.links || [];

                    for (const link of links) {
                        if (link.broken) continue;
                        const streamUrl = link.url || link.hls_url;
                        if (!streamUrl || seenUrls.has(streamUrl)) continue;

                        seenUrls.add(streamUrl);
                        streams.push({
                            name: SOURCE_NAME,
                            title: formatQuality(link),
                            url: streamUrl
                        });
                    }

                    if (streams.length > 0) break;
                } catch {
                    continue;
                }
            }

            return streams;
        } else if (type === 'series') {
            const results = await searchSeries(meta.name);
            if (!results.length) return [];

            const candidates = results
                .filter(s => titlesMatch(s.name, meta.name))
                .sort((a, b) => scoreCandidate(b, meta) - scoreCandidate(a, meta));

            if (!candidates.length) return [];

            const streams = [];
            const seenUrls = new Set();
            const topCandidates = candidates.slice(0, 3);
            const targetSeason = parseInt(season);
            const targetEpisode = parseInt(episode);

            for (const candidate of topCandidates) {
                try {
                    const detail = await requestApi(`/tv/${candidate.id}`);
                    const episodes = detail.data?.episodes || [];
                    const matchedEp = episodes.find(e =>
                        parseInt(e.season_number) === targetSeason &&
                        parseInt(e.episode_number) === targetEpisode
                    );

                    if (!matchedEp) continue;

                    const links = matchedEp.links || [];
                    for (const link of links) {
                        if (link.broken) continue;
                        const streamUrl = link.url || link.hls_url;
                        if (!streamUrl || seenUrls.has(streamUrl)) continue;

                        seenUrls.add(streamUrl);
                        streams.push({
                            name: SOURCE_NAME,
                            title: formatQuality(link),
                            url: streamUrl
                        });
                    }

                    if (streams.length > 0) break;
                } catch {
                    continue;
                }
            }

            return streams;
        }

        return [];
    }
};
