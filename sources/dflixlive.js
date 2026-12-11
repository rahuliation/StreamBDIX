// StreamBDIX - By Corpse
const { extractQuality, titlesMatch, normalize, axios } = require('./utils');

const SOURCE_NAME = 'DFLIX.LIVE';
const DFLIX_LIVE_URL = 'https://dflix.live';
const TMDB_IMG_BASE = 'https://image.tmdb.org/t/p';
const PAGE_SIZE = 60;
const TITLE_CACHE_TTL_MS = 5 * 60 * 1000;
const TITLE_CACHE_MAX = 200;

const titleCache = new Map();

const LANGUAGE_NAME_TO_CODE = {
    English: 'en',
    Hindi: 'hi',
    Bengali: 'bn',
    Tamil: 'ta',
    Telugu: 'te',
    Malayalam: 'ml',
    Kannada: 'kn',
    Korean: 'ko',
    Chinese: 'zh',
    Japanese: 'ja',
    French: 'fr',
    Spanish: 'es',
    Italian: 'it',
    Turkish: 'tr'
};

const CATALOG_CONFIG = {
    'dflixlive-recent-movies': { sort: 'added', order: 'desc' },
    'dflixlive-recent-series': { sort: 'added', order: 'desc' },
    'dflixlive-movies-en': { language: 'en', sort: 'added', order: 'desc' },
    'dflixlive-series-en': { language: 'en', sort: 'added', order: 'desc' },
    'dflixlive-movies-hi': { language: 'hi', sort: 'added', order: 'desc' },
    'dflixlive-series-hi': { language: 'hi', sort: 'added', order: 'desc' },
    'dflixlive-movies-bn': { language: 'bn', sort: 'added', order: 'desc' },
    'dflixlive-series-bn': { language: 'bn', sort: 'added', order: 'desc' },
    'dflixlive-movies-ta': { language: 'ta', sort: 'added', order: 'desc' },
    'dflixlive-series-ta': { language: 'ta', sort: 'added', order: 'desc' },
    'dflixlive-movies-te': { language: 'te', sort: 'added', order: 'desc' },
    'dflixlive-series-te': { language: 'te', sort: 'added', order: 'desc' },
    'dflixlive-movies-ml': { language: 'ml', sort: 'added', order: 'desc' },
    'dflixlive-series-ml': { language: 'ml', sort: 'added', order: 'desc' },
    'dflixlive-movies-ko': { language: 'ko', sort: 'added', order: 'desc' },
    'dflixlive-series-ko': { language: 'ko', sort: 'added', order: 'desc' },
    'dflixlive-movies-ja': { language: 'ja', sort: 'added', order: 'desc' },
    'dflixlive-series-ja': { language: 'ja', sort: 'added', order: 'desc' },
    'dflixlive-movies-zh': { language: 'zh', sort: 'added', order: 'desc' },
    'dflixlive-series-zh': { language: 'zh', sort: 'added', order: 'desc' },
    'dflixlive-movies-tr': { language: 'tr', sort: 'added', order: 'desc' },
    'dflixlive-series-tr': { language: 'tr', sort: 'added', order: 'desc' },
    'dflixlive-movies-anime': { anime: '1', sort: 'added', order: 'desc' },
    'dflixlive-series-anime': { anime: '1', sort: 'added', order: 'desc' }
};

const axiosConfig = {
    timeout: 8000,
    headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Accept': '*/*',
        'Referer': `${DFLIX_LIVE_URL}/`
    }
};

function buildImageUrl(imgPath, size = 'w500') {
    if (!imgPath || typeof imgPath !== 'string') return undefined;
    if (imgPath.startsWith('http://') || imgPath.startsWith('https://')) return imgPath;
    const normalizedPath = imgPath.startsWith('/') ? imgPath : `/${imgPath}`;
    return `${TMDB_IMG_BASE}/${size}${normalizedPath}`;
}

function parseJsonArray(val) {
    if (Array.isArray(val)) return val;
    if (typeof val === 'string') {
        try {
            const parsed = JSON.parse(val);
            if (Array.isArray(parsed)) return parsed;
        } catch {}
    }
    return [];
}

function extractBalancedJson(text, startIdx, openChar = '{', closeChar = '}') {
    if (startIdx < 0 || text[startIdx] !== openChar) return null;
    let depth = 0;
    let inString = false;
    let escaped = false;

    for (let i = startIdx; i < text.length; i++) {
        const ch = text[i];
        if (inString) {
            if (escaped) {
                escaped = false;
            } else if (ch === '\\') {
                escaped = true;
            } else if (ch === '"') {
                inString = false;
            }
            continue;
        }
        if (ch === '"') {
            inString = true;
        } else if (ch === openChar) {
            depth++;
        } else if (ch === closeChar) {
            depth--;
            if (depth === 0) {
                return text.slice(startIdx, i + 1);
            }
        }
    }
    return null;
}

function parseTitleObject(payload, titleId) {
    if (!payload || typeof payload !== 'string') return null;

    const markers = [
        `"title":{"id":${titleId},`,
        `"title": {"id": ${titleId},`
    ];

    for (const text of [payload, payload.includes('\\"') ? payload.replace(/\\"/g, '"') : null]) {
        if (!text) continue;
        for (const marker of markers) {
            const idx = text.indexOf(marker);
            if (idx === -1) continue;
            const objStart = text.indexOf('{', idx);
            const rawJson = extractBalancedJson(text, objStart);
            if (!rawJson) continue;
            try {
                const parsed = JSON.parse(rawJson);
                if (parsed && String(parsed.id) === String(titleId)) {
                    return parsed;
                }
            } catch {}
        }
    }
    return null;
}

async function search(query, limit = 20) {
    try {
        const response = await axios.get(`${DFLIX_LIVE_URL}/api/search`, {
            params: { q: query, limit },
            ...axiosConfig
        });
        return response.data?.results || [];
    } catch {
        return [];
    }
}

function parseTitleFiles(payload, titleId) {
    if (!payload || typeof payload !== 'string') return [];

    // Normalizing escaped quotes if response was wrapped in HTML Next.js script tags
    const normalizedText = payload.includes('\\"') ? payload.replace(/\\"/g, '"') : payload;
    const fileRegex = new RegExp(`\\{"id":\\s*(\\d+)\\s*,\\s*"titleId":\\s*${titleId}\\s*,[^{}]*\\}`, 'g');
    const files = [];
    const seen = new Set();
    let match;

    while ((match = fileRegex.exec(normalizedText)) !== null) {
        try {
            const obj = JSON.parse(match[0]);
            if (obj && obj.id && !seen.has(obj.id)) {
                seen.add(obj.id);
                files.push(obj);
            }
        } catch {}
    }
    return files;
}

async function getTitleDetails(titleId) {
    const key = String(titleId);
    const cached = titleCache.get(key);
    if (cached && Date.now() < cached.expiresAt) {
        return cached.data;
    }

    try {
        const response = await axios.get(`${DFLIX_LIVE_URL}/title/${titleId}`, {
            ...axiosConfig,
            headers: {
                ...axiosConfig.headers,
                'RSC': '1'
            }
        });
        const text = typeof response.data === 'string' ? response.data : JSON.stringify(response.data);
        const titleObj = parseTitleObject(text, titleId);
        if (titleObj) {
            if (!Array.isArray(titleObj.files) || titleObj.files.length === 0) {
                titleObj.files = parseTitleFiles(text, titleId);
            }
            if (titleCache.size >= TITLE_CACHE_MAX) {
                const oldestKey = titleCache.keys().next().value;
                titleCache.delete(oldestKey);
            }
            titleCache.set(key, { data: titleObj, expiresAt: Date.now() + TITLE_CACHE_TTL_MS });
            return titleObj;
        }
        const files = parseTitleFiles(text, titleId);
        if (files.length > 0) {
            return { id: parseInt(titleId, 10) || titleId, files };
        }
        return null;
    } catch {
        return null;
    }
}

async function getTitleFiles(titleId) {
    const detail = await getTitleDetails(titleId);
    return detail?.files || [];
}

function extractSeasonEpisode(file) {
    let fileSeason = file.season != null ? parseInt(file.season, 10) : null;
    let fileEpisode = file.episode != null ? parseInt(file.episode, 10) : null;

    if (fileSeason === null || Number.isNaN(fileSeason) || fileEpisode === null || Number.isNaN(fileEpisode)) {
        const match = (file.path || '').match(/S0*(\d+)\D*E0*(\d+)/i);
        if (match) {
            fileSeason = parseInt(match[1], 10);
            fileEpisode = parseInt(match[2], 10);
        }
    }
    return { season: fileSeason, episode: fileEpisode };
}

function filesToStreams(files, type, meta, season, episode, seenUrls = new Set()) {
    const streams = [];
    for (const file of files) {
        if (type === 'movie') {
            if (meta?.imdb_id && file.path && file.path.toLowerCase().includes(meta.imdb_id.toLowerCase())) {
                // High confidence match
            } else if (file.season != null && file.season !== 0) {
                continue;
            }

            const ext = file.container ? `.${file.container}` : '';
            const streamUrl = `${DFLIX_LIVE_URL}/api/stream/${file.id}${ext}`;
            if (!seenUrls.has(streamUrl)) {
                seenUrls.add(streamUrl);
                streams.push({
                    name: SOURCE_NAME,
                    title: formatQuality(file),
                    url: streamUrl
                });
            }
        } else if (type === 'series') {
            const { season: fileSeason, episode: fileEpisode } = extractSeasonEpisode(file);
            if (fileSeason === parseInt(season, 10) && fileEpisode === parseInt(episode, 10)) {
                const ext = file.container ? `.${file.container}` : '';
                const streamUrl = `${DFLIX_LIVE_URL}/api/stream/${file.id}${ext}`;
                if (!seenUrls.has(streamUrl)) {
                    seenUrls.add(streamUrl);
                    streams.push({
                        name: SOURCE_NAME,
                        title: formatQuality(file),
                        url: streamUrl
                    });
                }
            }
        }
    }
    return streams;
}

function formatQuality(file) {
    let q = extractQuality(file.path || '');
    if (q === 'Unknown' && file.quality) {
        q = extractQuality(`${file.quality} ${file.codec || ''}`);
    }
    if (q === 'Unknown') {
        const parts = [];
        if (file.quality) parts.push(file.quality);
        if (file.codec) parts.push(file.codec);
        if (file.container) parts.push(file.container.toUpperCase());
        q = parts.join(' ') || 'Unknown';
    }
    return q;
}

function scoreCandidate(candidate, meta) {
    let score = 0;
    const cTitle = normalize(candidate.title);
    const mTitle = normalize(meta.name);

    if (cTitle === mTitle) score += 50;
    else if (cTitle.startsWith(mTitle) || mTitle.startsWith(cTitle)) score += 30;
    else score += 10;

    if (meta.year && candidate.year) {
        const diff = Math.abs(parseInt(candidate.year) - parseInt(meta.year));
        if (diff === 0) score += 40;
        else if (diff === 1) score += 20;
        else if (diff > 2) score -= 30;
    }
    return score;
}

module.exports = {
    name: SOURCE_NAME,
    types: ['movie', 'series'],

    getTitleDetails,

    async getCatalog(type, catalogId, extra = {}) {
        const cfg = CATALOG_CONFIG[catalogId];
        if (!cfg) return [];

        const expectedKind = type === 'movie' ? 'movie' : 'tv';
        let items = [];

        if (extra.search) {
            const results = await search(extra.search, 40);
            items = results.filter(r => r.kind === expectedKind);
        } else {
            const skip = Math.max(0, parseInt(extra.skip, 10) || 0);
            const page = Math.floor(skip / PAGE_SIZE) + 1;
            const offset = skip % PAGE_SIZE;

            const params = {
                kind: expectedKind,
                sort: cfg.sort || 'added',
                order: cfg.order || 'desc',
                page
            };

            if (cfg.language) {
                params.language = cfg.language;
            } else if (extra.genre && LANGUAGE_NAME_TO_CODE[extra.genre]) {
                params.language = LANGUAGE_NAME_TO_CODE[extra.genre];
            }

            if (cfg.anime) {
                params.anime = cfg.anime;
            }

            try {
                const response = await axios.get(`${DFLIX_LIVE_URL}/api/browse`, {
                    params,
                    ...axiosConfig
                });
                const pageItems = response.data?.items || [];
                items = offset > 0 ? pageItems.slice(offset) : pageItems;
            } catch {
                return [];
            }
        }

        const seenIds = new Set();
        const metas = [];
        for (const item of items) {
            if (!item || !item.id || !item.title || seenIds.has(item.id)) continue;
            seenIds.add(item.id);

            const meta = {
                id: `dflixlive:${item.id}`,
                type,
                name: item.title,
                posterShape: 'poster'
            };
            const poster = buildImageUrl(item.posterPath, 'w500');
            if (poster) meta.poster = poster;
            if (item.year) meta.releaseInfo = String(item.year);
            if (item.rating) meta.imdbRating = Number(item.rating).toFixed(1);
            if (item.overview) meta.description = item.overview;
            else if (item.quality) meta.description = `Quality: ${item.quality}`;
            metas.push(meta);
        }
        return metas;
    },

    async getMeta(type, titleId) {
        const title = await getTitleDetails(titleId);
        if (!title || !title.title) return null;

        const meta = {
            id: `dflixlive:${title.id}`,
            type,
            name: title.title,
            posterShape: 'poster'
        };

        const poster = buildImageUrl(title.posterPath, 'w500');
        if (poster) meta.poster = poster;

        const background = buildImageUrl(title.backdropPath, 'w1280');
        if (background) meta.background = background;

        if (title.overview) meta.description = title.overview;
        if (title.year) meta.releaseInfo = String(title.year);
        if (title.rating) meta.imdbRating = Number(title.rating).toFixed(1);
        if (title.runtime) meta.runtime = `${title.runtime} min`;

        const genres = parseJsonArray(title.genres);
        if (genres.length > 0) meta.genres = genres;

        if (title.trailerKey) {
            meta.trailers = [{ source: title.trailerKey, type: 'Trailer' }];
        }

        if (type === 'series' && Array.isArray(title.files)) {
            const videoMap = new Map();
            for (const file of title.files) {
                const { season, episode } = extractSeasonEpisode(file);
                if (season === null || episode === null || Number.isNaN(season) || Number.isNaN(episode)) {
                    continue;
                }
                const epKey = `${season}:${episode}`;
                if (!videoMap.has(epKey)) {
                    const video = {
                        id: `dflixlive:${title.id}:${season}:${episode}`,
                        title: file.episodeTitle || `Episode ${episode}`,
                        season,
                        episode
                    };
                    if (file.episodeOverview) video.overview = file.episodeOverview;
                    const thumb = buildImageUrl(file.stillPath, 'w500');
                    if (thumb) video.thumbnail = thumb;
                    if (file.airDate) {
                        const dt = new Date(file.airDate);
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

    async getStreamsByTitleId(type, titleId, season, episode) {
        const files = await getTitleFiles(titleId);
        if (!files || files.length === 0) return [];
        return filesToStreams(files, type, null, season, episode);
    },

    async getStreams(type, meta, season, episode) {
        if (!meta || !meta.name) return [];

        const expectedKind = type === 'movie' ? 'movie' : 'tv';
        const results = await search(meta.name);
        if (!results || results.length === 0) return [];

        const candidates = results
            .filter(r => r.kind === expectedKind && titlesMatch(r.title, meta.name))
            .sort((a, b) => scoreCandidate(b, meta) - scoreCandidate(a, meta));

        if (candidates.length === 0) return [];

        const streams = [];
        const seenUrls = new Set();
        const topCandidates = candidates.slice(0, 3);

        for (const candidate of topCandidates) {
            const files = await getTitleFiles(candidate.id);
            if (!files || files.length === 0) continue;

            const candidateStreams = filesToStreams(files, type, meta, season, episode, seenUrls);
            streams.push(...candidateStreams);

            if (streams.length > 0) break;
        }

        return streams;
    }
};

