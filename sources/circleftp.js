// StreamBDIX - By Corpse
const { extractQuality, titlesMatch, extractYear, axios } = require('./utils');
const SOURCE_NAME = 'CircleFTP';
const API_URL = 'http://new.circleftp.net:5000/api';
const UPLOADS_URL = 'http://new.circleftp.net:5000/uploads';
const PAGE_SIZE = 40;
const POST_CACHE_TTL_MS = 5 * 60 * 1000;
const POST_CACHE_MAX = 200;

const postCache = new Map();

const GENRE_TO_CATEGORY = {
    'English Movies': 6,
    'Hindi Movies': 2,
    'Hindi Dubbed': 7,
    'South Indian': 4,
    'South Indian Dubbed': 3,
    'Foreign Movies': 8,
    'Animation': 1,
    'Animation Dubbed': 20,
    'English & Foreign': 9,
    'Hindi Serials': 5,
    'Dubbed Shows': 22,
    'Indian TV Shows': 238,
    'Anime Series': 21
};

const CATALOG_CONFIG = {
    'circleftp-movies-en': { category: 6 },
    'circleftp-series-en': { category: 9 },
    'circleftp-movies-hi': { category: 2 },
    'circleftp-series-hi': { category: 5 },
    'circleftp-movies-dubbed': { category: 7 },
    'circleftp-series-dubbed': { category: 22 },
    'circleftp-movies-south': { category: 4 },
    'circleftp-movies-south-dubbed': { category: 3 },
    'circleftp-movies-foreign': { category: 8 },
    'circleftp-movies-animation': { category: 1 },
    'circleftp-series-anime': { category: 21 }
};

function buildPosterUrl(img) {
    if (!img || typeof img !== 'string') return undefined;
    if (img.startsWith('http://') || img.startsWith('https://')) return img;
    return `${UPLOADS_URL}/${img.replace(/^\/+/, '')}`;
}

function extractSeasonNumber(seasonName, fallbackIndex) {
    const num = parseInt(String(seasonName || '').replace(/\D/g, ''), 10);
    return Number.isNaN(num) ? fallbackIndex + 1 : num;
}

function extractEpisodeNumber(title) {
    let m = (title || '').match(/S:?\d+[\.:]*E:?(\d+)/i);
    if (!m) m = (title || '').match(/Episode[:\s]*(\d+)/i);
    return m ? parseInt(m[1], 10) : null;
}

async function search(query, limit) {
    try {
        const params = { searchTerm: query, order: 'desc' };
        if (limit) params.limit = limit;
        const response = await axios.get(`${API_URL}/posts`, {
            params,
            timeout: 8000
        });
        return response.data.posts || [];
    } catch { return []; }
}

async function getPostDetails(id) {
    const key = String(id);
    const cached = postCache.get(key);
    if (cached && Date.now() < cached.expiresAt) {
        return cached.data;
    }

    try {
        const response = await axios.get(`${API_URL}/posts/${id}`, { timeout: 8000 });
        const data = response.data;
        if (data && data.id) {
            if (postCache.size >= POST_CACHE_MAX) {
                const oldestKey = postCache.keys().next().value;
                postCache.delete(oldestKey);
            }
            postCache.set(key, { data, expiresAt: Date.now() + POST_CACHE_TTL_MS });
        }
        return data;
    } catch { return null; }
}
async function getMovieStreams(name, year) {
    const posts = await search(name);
    const matches = posts.filter(p => {
        if (p.type !== 'singleVideo') return false;
        if (!titlesMatch(p.name || p.title, name)) return false;
        if (year && p.year && Math.abs(parseInt(p.year) - year) > 1) return false;
        return true;
    });
    if (matches.length === 0) return [];
    const details = await Promise.all(matches.map(m => getPostDetails(m.id).catch(() => null)));
    const streams = [];
    const seen = new Set();
    for (let i = 0; i < matches.length; i++) {
        const detail = details[i];
        if (!detail || !detail.content) continue;
        if (seen.has(detail.content)) continue;
        seen.add(detail.content);
        streams.push({
            name: SOURCE_NAME,
            title: extractQuality(matches[i].quality || matches[i].title || detail.content),
            url: detail.content
        });
    }
    return streams;
}
async function getSeriesStreams(name, season, episode) {
    const posts = await search(name);
    const matches = posts.filter(p => {
        if (p.type !== 'series') return false;
        if (!titlesMatch(p.name || p.title, name)) return false;
        return true;
    });
    if (matches.length === 0) return [];
    const details = await Promise.all(matches.map(m => getPostDetails(m.id).catch(() => null)));
    const streams = [];
    const seen = new Set();
    for (let i = 0; i < matches.length; i++) {
        const detail = details[i];
        if (!detail || !Array.isArray(detail.content)) continue;
        const seasonData = detail.content.find(s => {
            const num = parseInt(s.seasonName.replace(/\D/g, ''));
            return num === season;
        });
        if (!seasonData || !seasonData.episodes) continue;
        const ep = seasonData.episodes.find(e => extractEpisodeNumber(e.title) === episode);
        if (!ep || !ep.link) continue;
        if (seen.has(ep.link)) continue;
        seen.add(ep.link);
        streams.push({
            name: SOURCE_NAME,
            title: extractQuality(matches[i].quality || matches[i].title || ep.link),
            url: ep.link
        });
    }
    return streams;
}
module.exports = {
    name: SOURCE_NAME,
    types: ['movie', 'series'],

    async getTitleDetails(postId) {
        const post = await getPostDetails(postId);
        if (!post) return null;
        return {
            id: post.id,
            title: (post.name || post.title || '').trim(),
            year: parseInt(post.year, 10) || extractYear(post.title) || undefined,
            post
        };
    },

    async getCatalog(type, catalogId, extra = {}) {
        const cfg = CATALOG_CONFIG[catalogId];
        if (!cfg) return [];

        const expectedPostType = type === 'movie' ? 'singleVideo' : 'series';
        let posts = [];

        if (extra.search) {
            posts = await search(extra.search, PAGE_SIZE);
        } else {
            const skip = Math.max(0, parseInt(extra.skip, 10) || 0);
            const page = Math.floor(skip / PAGE_SIZE) + 1;
            const offset = skip % PAGE_SIZE;
            const category = (extra.genre && GENRE_TO_CATEGORY[extra.genre]) || cfg.category;

            try {
                const response = await axios.get(`${API_URL}/posts`, {
                    params: { category, order: 'desc', page, limit: PAGE_SIZE },
                    timeout: 8000
                });
                const pagePosts = response.data?.posts || [];
                posts = offset > 0 ? pagePosts.slice(offset) : pagePosts;
            } catch {
                return [];
            }
        }

        const seenIds = new Set();
        const metas = [];
        for (const post of posts) {
            if (!post || !post.id || post.type !== expectedPostType || seenIds.has(post.id)) continue;
            const name = (post.name || post.title || '').trim();
            if (!name) continue;
            seenIds.add(post.id);

            const meta = {
                id: `circleftp:${post.id}`,
                type,
                name,
                posterShape: 'poster'
            };
            const poster = buildPosterUrl(post.imageSm || post.image);
            if (poster) meta.poster = poster;
            if (post.year) meta.releaseInfo = String(post.year);
            if (post.metaData) meta.description = post.metaData;
            else if (post.quality) meta.description = `Quality: ${post.quality}`;
            metas.push(meta);
        }
        return metas;
    },

    async getMeta(type, postId) {
        const post = await getPostDetails(postId);
        if (!post) return null;

        const name = (post.name || post.title || '').trim();
        if (!name) return null;

        const meta = {
            id: `circleftp:${post.id}`,
            type,
            name,
            posterShape: 'poster'
        };

        const poster = buildPosterUrl(post.image || post.imageSm);
        if (poster) meta.poster = poster;
        if (post.cover) {
            const bg = buildPosterUrl(post.cover);
            if (bg) meta.background = bg;
        }
        if (post.metaData) meta.description = post.metaData;
        if (post.year) meta.releaseInfo = String(post.year);
        if (post.watchTime) meta.runtime = post.watchTime;

        if (Array.isArray(post.categories)) {
            const genres = post.categories
                .filter(c => c.type === 'main' && c.name && c.name !== 'Featured Post')
                .map(c => c.name);
            if (genres.length > 0) meta.genres = genres;
        }

        if (type === 'series' && Array.isArray(post.content)) {
            const videoMap = new Map();
            post.content.forEach((seasonObj, sIdx) => {
                const seasonNum = extractSeasonNumber(seasonObj.seasonName, sIdx);
                const episodes = Array.isArray(seasonObj.episodes) ? seasonObj.episodes : [];
                episodes.forEach((ep, epIdx) => {
                    if (!ep || !ep.link) return;
                    const epNum = extractEpisodeNumber(ep.title) || (epIdx + 1);
                    const epKey = `${seasonNum}:${epNum}`;
                    if (!videoMap.has(epKey)) {
                        videoMap.set(epKey, {
                            id: `circleftp:${post.id}:${seasonNum}:${epNum}`,
                            title: ep.title || `Episode ${epNum}`,
                            season: seasonNum,
                            episode: epNum
                        });
                    }
                });
            });

            meta.videos = Array.from(videoMap.values()).sort((a, b) =>
                a.season !== b.season ? a.season - b.season : a.episode - b.episode
            );
        }

        return meta;
    },

    async getStreamsByTitleId(type, postId, season, episode) {
        const post = await getPostDetails(postId);
        if (!post || !post.content) return [];

        if (type === 'movie') {
            if (typeof post.content !== 'string') return [];
            return [{
                name: SOURCE_NAME,
                title: extractQuality(post.quality || post.title || post.content),
                url: post.content
            }];
        }

        if (type === 'series' && Array.isArray(post.content)) {
            const targetSeason = parseInt(season, 10);
            const targetEpisode = parseInt(episode, 10);
            const streams = [];
            const seen = new Set();

            post.content.forEach((seasonObj, sIdx) => {
                const seasonNum = extractSeasonNumber(seasonObj.seasonName, sIdx);
                if (seasonNum !== targetSeason) return;

                const episodes = Array.isArray(seasonObj.episodes) ? seasonObj.episodes : [];
                episodes.forEach((ep, epIdx) => {
                    if (!ep || !ep.link) return;
                    const epNum = extractEpisodeNumber(ep.title) || (epIdx + 1);
                    if (epNum !== targetEpisode || seen.has(ep.link)) return;

                    seen.add(ep.link);
                    streams.push({
                        name: SOURCE_NAME,
                        title: extractQuality(seasonObj.seasonName || post.quality || ep.title || ep.link),
                        url: ep.link
                    });
                });
            });

            return streams;
        }

        return [];
    },

    async getStreams(type, meta, season, episode) {
        const name = meta.name;
        if (!name) return [];
        if (type === 'movie') {
            return await getMovieStreams(name, meta.year);
        } else {
            return await getSeriesStreams(name, season, episode);
        }
    }
};
