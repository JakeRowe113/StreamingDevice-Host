/**
 * remote/qr.js
 * Lightweight, zero-dependency QR Code generator (Byte mode, ECC Level M, Versions 1-10)
 * Produces a crisp, scannable SVG string for URLs up to ~200 bytes.
 */
(function (root) {
    'use strict';

    // GF(256) with primitive polynomial 0x11D
    const EXP = new Uint8Array(512);
    const LOG = new Uint8Array(256);
    {
        let x = 1;
        for (let i = 0; i < 255; i++) {
            EXP[i] = x;
            LOG[x] = i;
            x <<= 1;
            if (x & 0x100) x ^= 0x11d;
        }
        for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
    }

    function gfMul(a, b) {
        if (a === 0 || b === 0) return 0;
        return EXP[LOG[a] + LOG[b]];
    }

    function rsGeneratorPoly(degree) {
        let poly = [1];
        for (let i = 0; i < degree; i++) {
            const next = new Array(poly.length + 1).fill(0);
            for (let j = 0; j < poly.length; j++) {
                next[j] ^= poly[j];
                next[j + 1] ^= gfMul(poly[j], EXP[i]);
            }
            poly = next;
        }
        return poly;
    }

    function rsEncode(data, ecCount) {
        const gen = rsGeneratorPoly(ecCount);
        const rem = new Uint8Array(ecCount);
        for (let i = 0; i < data.length; i++) {
            const factor = data[i] ^ rem[0];
            for (let j = 0; j < ecCount - 1; j++) rem[j] = rem[j + 1];
            rem[ecCount - 1] = 0;
            if (factor !== 0) {
                for (let j = 0; j < ecCount; j++) {
                    rem[j] ^= gfMul(gen[j + 1], factor);
                }
            }
        }
        return rem;
    }

    // Version specs for ECC Level M (versions 1..10):
    // [totalCodewords, ecPerBlock, g1Blocks, g1Data, g2Blocks, g2Data, alignCenters]
    const VER_M = [
        null,
        [26, 10, 1, 16, 0, 0, []],
        [44, 16, 1, 28, 0, 0, [6, 18]],
        [70, 26, 1, 44, 0, 0, [6, 22]],
        [100, 18, 2, 32, 0, 0, [6, 26]],
        [134, 24, 2, 43, 0, 0, [6, 30]],
        [172, 16, 4, 27, 0, 0, [6, 34]],
        [196, 18, 4, 31, 0, 0, [6, 22, 38]],
        [242, 22, 2, 38, 2, 39, [6, 24, 42]],
        [292, 22, 3, 36, 2, 37, [6, 26, 46]],
        [346, 26, 4, 43, 1, 44, [6, 28, 50]]
    ];

    function utf8Bytes(str) {
        if (typeof Buffer !== 'undefined') return Array.from(Buffer.from(String(str), 'utf8'));
        return Array.from(new TextEncoder().encode(String(str)));
    }

    function pickVersion(byteLen) {
        for (let v = 1; v <= 10; v++) {
            const spec = VER_M[v];
            const dataCap = spec[2] * spec[3] + spec[4] * spec[5];
            const countBits = v < 10 ? 8 : 16;
            const totalBits = 4 + countBits + byteLen * 8;
            if (Math.ceil(totalBits / 8) <= dataCap) return v;
        }
        throw new Error('QR payload too long');
    }

    function buildCodewords(bytes, version) {
        const spec = VER_M[version];
        const ecPerBlock = spec[1];
        const g1Blocks = spec[2], g1Data = spec[3];
        const g2Blocks = spec[4], g2Data = spec[5];
        const dataCap = g1Blocks * g1Data + g2Blocks * g2Data;

        const bits = [];
        const pushBits = (val, len) => {
            for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
        };

        // Byte mode (0100)
        pushBits(0b0100, 4);
        pushBits(bytes.length, version < 10 ? 8 : 16);
        for (let i = 0; i < bytes.length; i++) pushBits(bytes[i], 8);

        // Terminator + byte alignment
        const maxBits = dataCap * 8;
        const termLen = Math.min(4, maxBits - bits.length);
        for (let i = 0; i < termLen; i++) bits.push(0);
        while (bits.length % 8 !== 0) bits.push(0);

        const dataBytes = [];
        for (let i = 0; i < bits.length; i += 8) {
            let b = 0;
            for (let j = 0; j < 8; j++) b = (b << 1) | bits[i + j];
            dataBytes.push(b);
        }

        const padBytes = [0xec, 0x11];
        let padIdx = 0;
        while (dataBytes.length < dataCap) {
            dataBytes.push(padBytes[padIdx & 1]);
            padIdx++;
        }

        // Split into RS blocks
        const dataBlocks = [];
        const ecBlocks = [];
        let offset = 0;
        for (let i = 0; i < g1Blocks; i++) {
            const blk = dataBytes.slice(offset, offset + g1Data);
            offset += g1Data;
            dataBlocks.push(blk);
            ecBlocks.push(rsEncode(blk, ecPerBlock));
        }
        for (let i = 0; i < g2Blocks; i++) {
            const blk = dataBytes.slice(offset, offset + g2Data);
            offset += g2Data;
            dataBlocks.push(blk);
            ecBlocks.push(rsEncode(blk, ecPerBlock));
        }

        // Interleave data then EC
        const out = [];
        const maxDataLen = Math.max(g1Data, g2Data);
        for (let i = 0; i < maxDataLen; i++) {
            for (let b = 0; b < dataBlocks.length; b++) {
                if (i < dataBlocks[b].length) out.push(dataBlocks[b][i]);
            }
        }
        for (let i = 0; i < ecPerBlock; i++) {
            for (let b = 0; b < ecBlocks.length; b++) {
                out.push(ecBlocks[b][i]);
            }
        }
        return out;
    }

    function createMatrix(size) {
        const mods = Array.from({ length: size }, () => new Uint8Array(size));
        const isFunc = Array.from({ length: size }, () => new Uint8Array(size));
        return { size, mods, isFunc };
    }

    function setFunc(m, r, c, dark) {
        if (r < 0 || c < 0 || r >= m.size || c >= m.size) return;
        m.mods[r][c] = dark ? 1 : 0;
        m.isFunc[r][c] = 1;
    }

    function drawFinder(m, top, left) {
        for (let dr = -1; dr <= 7; dr++) {
            for (let dc = -1; dc <= 7; dc++) {
                const r = top + dr, c = left + dc;
                if (r < 0 || c < 0 || r >= m.size || c >= m.size) continue;
                const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
                const isBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
                const isCenter = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
                setFunc(m, r, c, inOuter && (isBorder || isCenter));
            }
        }
    }

    function drawAlignment(m, cr, cc) {
        for (let dr = -2; dr <= 2; dr++) {
            for (let dc = -2; dc <= 2; dc++) {
                const dist = Math.max(Math.abs(dr), Math.abs(dc));
                setFunc(m, cr + dr, cc + dc, dist === 2 || dist === 0);
            }
        }
    }

    function reserveFormatAndVersion(m, version) {
        const s = m.size;
        for (let i = 0; i <= 8; i++) {
            if (i !== 6) {
                setFunc(m, 8, i, false);
                setFunc(m, i, 8, false);
            }
        }
        for (let i = 0; i < 8; i++) {
            setFunc(m, 8, s - 1 - i, false);
            setFunc(m, s - 1 - i, 8, false);
        }
        setFunc(m, s - 8, 8, true); // Dark module

        if (version >= 7) {
            let rem = version;
            for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
            const bits = (version << 12) | rem;
            for (let i = 0; i < 18; i++) {
                const bit = ((bits >>> i) & 1) === 1;
                const a = s - 11 + (i % 3);
                const b = Math.floor(i / 3);
                setFunc(m, a, b, bit);
                setFunc(m, b, a, bit);
            }
        }
    }

    function drawFormatBits(m, mask) {
        // ECC Level M = 00
        const data = (0b00 << 3) | mask;
        let rem = data;
        for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
        const bits = ((data << 10) | rem) ^ 0x5412;

        const s = m.size;
        for (let i = 0; i <= 5; i++) setFunc(m, 8, i, ((bits >>> (14 - i)) & 1) === 1);
        setFunc(m, 8, 7, ((bits >>> 8) & 1) === 1);
        setFunc(m, 8, 8, ((bits >>> 7) & 1) === 1);
        setFunc(m, 7, 8, ((bits >>> 6) & 1) === 1);
        for (let i = 9; i < 15; i++) setFunc(m, 14 - i, 8, ((bits >>> (14 - i)) & 1) === 1);

        for (let i = 0; i < 8; i++) setFunc(m, 8, s - 1 - i, ((bits >>> i) & 1) === 1);
        for (let i = 8; i < 15; i++) setFunc(m, s - 15 + i, 8, ((bits >>> i) & 1) === 1);
        setFunc(m, s - 8, 8, true);
    }

    function placeData(m, codewords) {
        const s = m.size;
        let bitIdx = 0;
        const totalBits = codewords.length * 8;
        let upward = true;

        for (let right = s - 1; right >= 1; right -= 2) {
            if (right === 6) right = 5;
            for (let vert = 0; vert < s; vert++) {
                const r = upward ? s - 1 - vert : vert;
                for (let j = 0; j < 2; j++) {
                    const c = right - j;
                    if (!m.isFunc[r][c]) {
                        let dark = 0;
                        if (bitIdx < totalBits) {
                            dark = (codewords[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1;
                            bitIdx++;
                        }
                        m.mods[r][c] = dark;
                    }
                }
            }
            upward = !upward;
        }
    }

    function maskBit(mask, r, c) {
        switch (mask) {
            case 0: return (r + c) % 2 === 0;
            case 1: return r % 2 === 0;
            case 2: return c % 3 === 0;
            case 3: return (r + c) % 3 === 0;
            case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
            case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
            case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
            case 7: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
            default: return false;
        }
    }

    function applyMask(m, mask) {
        for (let r = 0; r < m.size; r++) {
            for (let c = 0; c < m.size; c++) {
                if (!m.isFunc[r][c] && maskBit(mask, r, c)) {
                    m.mods[r][c] ^= 1;
                }
            }
        }
    }

    function penaltyScore(m) {
        const s = m.size;
        let score = 0;

        // Horizontal & vertical runs
        for (let r = 0; r < s; r++) {
            let runColor = m.mods[r][0], runLen = 1;
            for (let c = 1; c < s; c++) {
                if (m.mods[r][c] === runColor) {
                    runLen++;
                } else {
                    if (runLen >= 5) score += 3 + (runLen - 5);
                    runColor = m.mods[r][c];
                    runLen = 1;
                }
            }
            if (runLen >= 5) score += 3 + (runLen - 5);
        }
        for (let c = 0; c < s; c++) {
            let runColor = m.mods[0][c], runLen = 1;
            for (let r = 1; r < s; r++) {
                if (m.mods[r][c] === runColor) {
                    runLen++;
                } else {
                    if (runLen >= 5) score += 3 + (runLen - 5);
                    runColor = m.mods[r][c];
                    runLen = 1;
                }
            }
            if (runLen >= 5) score += 3 + (runLen - 5);
        }

        // 2x2 blocks
        for (let r = 0; r < s - 1; r++) {
            for (let c = 0; c < s - 1; c++) {
                const v = m.mods[r][c];
                if (v === m.mods[r][c + 1] && v === m.mods[r + 1][c] && v === m.mods[r + 1][c + 1]) {
                    score += 3;
                }
            }
        }

        // Dark ratio
        let dark = 0;
        for (let r = 0; r < s; r++) {
            for (let c = 0; c < s; c++) dark += m.mods[r][c];
        }
        const pct = (dark * 100) / (s * s);
        score += Math.floor(Math.abs(pct - 50) / 5) * 10;
        return score;
    }

    function encodeMatrix(text) {
        const bytes = utf8Bytes(text);
        const version = pickVersion(bytes.length);
        const size = version * 4 + 17;
        const m = createMatrix(size);

        drawFinder(m, 0, 0);
        drawFinder(m, 0, size - 7);
        drawFinder(m, size - 7, 0);

        // Timing patterns
        for (let i = 8; i < size - 8; i++) {
            setFunc(m, 6, i, i % 2 === 0);
            setFunc(m, i, 6, i % 2 === 0);
        }

        // Alignment patterns
        const centers = VER_M[version][6];
        for (let i = 0; i < centers.length; i++) {
            for (let j = 0; j < centers.length; j++) {
                const r = centers[i], c = centers[j];
                if ((r === 6 && c === 6) || (r === 6 && c === size - 7) || (r === size - 7 && c === 6)) continue;
                drawAlignment(m, r, c);
            }
        }

        reserveFormatAndVersion(m, version);
        const codewords = buildCodewords(bytes, version);
        placeData(m, codewords);

        let bestMask = 0;
        let bestPenalty = Infinity;
        for (let mask = 0; mask < 8; mask++) {
            applyMask(m, mask);
            drawFormatBits(m, mask);
            const p = penaltyScore(m);
            if (p < bestPenalty) {
                bestPenalty = p;
                bestMask = mask;
            }
            applyMask(m, mask);
        }

        applyMask(m, bestMask);
        drawFormatBits(m, bestMask);
        return m;
    }

    function toSvg(text, options) {
        const opts = options || {};
        const quiet = opts.quietZone !== undefined ? opts.quietZone : 3;
        const fg = opts.fg || '#000000';
        const bg = opts.bg || '#ffffff';
        const m = encodeMatrix(text);
        const total = m.size + quiet * 2;
        const parts = [];
        for (let r = 0; r < m.size; r++) {
            for (let c = 0; c < m.size; c++) {
                if (m.mods[r][c]) {
                    parts.push(`M${c + quiet},${r + quiet}h1v1h-1z`);
                }
            }
        }
        return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" shape-rendering="crispEdges"><rect width="${total}" height="${total}" fill="${bg}"/><path d="${parts.join('')}" fill="${fg}"/></svg>`;
    }

    const api = { encodeMatrix, toSvg };
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = api;
    } else {
        root.QRCodeSVG = api;
    }
})(typeof window !== 'undefined' ? window : globalThis);
