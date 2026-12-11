// StreamBDIX - By Corpse
const { extractQuality, titlesMatch, normalize, axios } = require('./utils');

const SOURCE_NAME = 'CTGMovies';
const API_BASE = 'https://cockpit.ctgmovies.com/api/v1';
const PAGE_SIZE = 40;
const DETAIL_CACHE_TTL_MS = 5 * 60 * 1000;
const DETAIL_CACHE_MAX = 200;

const detailCache = new Map();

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

function extractYearFromItem(item) {
    if (item.year) return parseInt(item.year, 10) || undefined;
    const dateStr = item.release_date || item.first_air_date;
    if (dateStr) {
        const y = parseInt(String(dateStr).slice(0, 4), 10);
        if (!Number.isNaN(y)) return y;
    }
    return undefined;
}

function extractYoutubeId(url) {
    if (!url || typeof url !== 'string') return null;
    const m = url.match(/(?:youtu\.be\/|youtube\.com\/(?:watch\?v=|embed\/|shorts\/))([a-zA-Z0-9_-]{11})/);
    return m ? m[1] : null;
}

function parseGenres(genres) {
    if (Array.isArray(genres)) return genres.filter(Boolean);
    if (typeof genres === 'string') {
        return genres.split(',').map(g => g.trim()).filter(Boolean);
    }
    return [];
}

async function fetchDetail(type, id) {
    const key = `${type}:${id}`;
    const cached = detailCache.get(key);
    if (cached && Date.now() < cached.expiresAt) {
        return cached.data;
    }

    try {
        const endpoint = type === 'movie' ? `/movies/${id}` : `/tv/${id}`;
        const res = await requestApi(endpoint);
        const data = res.data;
        if (data && data.id) {
            if (detailCache.size >= DETAIL_CACHE_MAX) {
                const oldestKey = detailCache.keys().next().value;
                detailCache.delete(oldestKey);
            }
            detailCache.set(key, { data, expiresAt: Date.now() + DETAIL_CACHE_TTL_MS });
            return data;
        }
    } catch {}
    return null;
}

function linksToStreams(links, seenUrls = new Set()) {
    const streams = [];
    for (const link of links || []) {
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
    return streams;
}

module.exports = {
    name: SOURCE_NAME,
    types: ['movie', 'series'],

    async getTitleDetails(id, type = 'movie') {
        const detail = await fetchDetail(type, id);
        if (!detail) return null;
        return {
            id: detail.id,
            title: detail.title || detail.name || '',
            year: extractYearFromItem(detail),
            detail
        };
    },

    async getCatalog(type, catalogId, extra = {}) {
        if (catalogId !== 'ctgmovies-recent-movies' && catalogId !== 'ctgmovies-recent-series') {
            return [];
        }

        let items = [];
        if (extra.search) {
            items = type === 'movie'
                ? await searchMovies(extra.search)
                : await searchSeries(extra.search);
        } else {
            const skip = Math.max(0, parseInt(extra.skip, 10) || 0);
            const page = Math.floor(skip / PAGE_SIZE) + 1;
            const offset = skip % PAGE_SIZE;

            try {
                const endpoint = type === 'movie' ? '/movies' : '/tv';
                const res = await requestApi(endpoint, { params: { page, limit: PAGE_SIZE } });
                let rawList = [];
                if (type === 'movie') {
                    rawList = (res.data?.movies || []).filter(m => !m.is_tv_show);
                } else {
                    rawList = Array.isArray(res.data) ? res.data : (res.data?.series || res.data?.tv || []);
                }
                items = offset > 0 ? rawList.slice(offset) : rawList;
            } catch {
                return [];
            }
        }

        const seenIds = new Set();
        const metas = [];
        for (const item of items) {
            const name = (item?.title || item?.name || '').trim();
            if (!item || !item.id || !name || seenIds.has(item.id)) continue;
            seenIds.add(item.id);

            const meta = {
                id: `ctgmovies:${item.id}`,
                type,
                name,
                posterShape: 'poster'
            };
            if (item.poster_url) meta.poster = item.poster_url;
            const year = extractYearFromItem(item);
            if (year) meta.releaseInfo = String(year);
            if (item.rating || item.imdb_rating) {
                meta.imdbRating = Number(item.imdb_rating || item.rating).toFixed(1);
            }
            if (item.overview) meta.description = item.overview;
            else if (item.quality) meta.description = `Quality: ${item.quality}`;
            metas.push(meta);
        }
        return metas;
    },

    async getMeta(type, id) {
        const detail = await fetchDetail(type, id);
        if (!detail) return null;

        const name = (detail.title || detail.name || '').trim();
        if (!name) return null;

        const meta = {
            id: `ctgmovies:${detail.id}`,
            type,
            name,
            posterShape: 'poster'
        };

        if (detail.poster_url) meta.poster = detail.poster_url;
        if (detail.backdrop_url) meta.background = detail.backdrop_url;
        if (detail.overview) meta.description = detail.overview;

        const year = extractYearFromItem(detail);
        if (year) meta.releaseInfo = String(year);

        if (detail.imdb_rating || detail.rating) {
            meta.imdbRating = Number(detail.imdb_rating || detail.rating).toFixed(1);
        }
        if (detail.runtime) meta.runtime = `${detail.runtime} min`;

        const genres = parseGenres(detail.genres);
        if (genres.length > 0) meta.genres = genres;

        const ytId = extractYoutubeId(detail.trailer_url);
        if (ytId) {
            meta.trailers = [{ source: ytId, type: 'Trailer' }];
        }

        if (type === 'series' && Array.isArray(detail.episodes)) {
            const videoMap = new Map();
            for (const ep of detail.episodes) {
                if (!ep) continue;
                const validLinks = (ep.links || []).filter(l => !l.broken && (l.url || l.hls_url));
                if (validLinks.length === 0) continue;

                const s = parseInt(ep.season_number, 10);
                const e = parseInt(ep.episode_number, 10);
                if (Number.isNaN(s) || Number.isNaN(e)) continue;

                const epKey = `${s}:${e}`;
                if (!videoMap.has(epKey)) {
                    const video = {
                        id: `ctgmovies:${detail.id}:${s}:${e}`,
                        title: ep.name || `Episode ${e}`,
                        season: s,
                        episode: e
                    };
                    if (ep.overview) video.overview = ep.overview;
                    if (ep.still_url) video.thumbnail = ep.still_url;
                    if (ep.air_date) {
                        const dt = new Date(ep.air_date);
                        if (!Number.isNaN(dt.getTime())) video.released = dt.toISOString();
                    }
                    videoMap.set(epKey, video);
                }
            }

            meta.videos = Array.from(videoMap.values()).sort((a, b) =>
                a.season !== b.season ? a.season - b.season : a.episode - b.episode
            );
        }

        return meta;
    },

    async getStreamsByTitleId(type, id, season, episode) {
        const detail = await fetchDetail(type, id);
        if (!detail) return [];

        if (type === 'movie') {
            return linksToStreams(detail.links);
        }

        if (type === 'series' && Array.isArray(detail.episodes)) {
            const targetSeason = parseInt(season, 10);
            const targetEpisode = parseInt(episode, 10);
            const seenUrls = new Set();
            const streams = [];

            for (const ep of detail.episodes) {
                if (parseInt(ep.season_number, 10) === targetSeason &&
                    parseInt(ep.episode_number, 10) === targetEpisode) {
                    streams.push(...linksToStreams(ep.links, seenUrls));
                }
            }
            return streams;
        }

        return [];
    },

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
