(function (global) {
  'use strict';

  var hkvCache = {};

  function fetchHKV(url) {
    if (hkvCache[url]) return hkvCache[url];
    var p = fetch(url)
      .then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.arrayBuffer();
      })
      .then(function (buf) {
        if (typeof DecompressionStream === 'undefined') {
          throw new Error('DecompressionStream indisponible');
        }
        var ds = new DecompressionStream('gzip');
        return new Response(new Blob([buf]).stream().pipeThrough(ds)).arrayBuffer();
      })
      .then(function (raw) {
        var dv = new DataView(raw);
        var magic = String.fromCharCode(dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3));
        if (magic !== 'HKV1') throw new Error('Format HKV invalide');
        var w = dv.getUint16(4, true);
        var h = dv.getUint16(6, true);
        var vmin = dv.getFloat32(8, true);
        var vmax = dv.getFloat32(12, true);
        var q = new Uint16Array(raw, 16, w * h);
        return { w: w, h: h, vmin: vmin, vmax: vmax, span: (vmax - vmin) || 1.0, q: q };
      })
      .catch(function (err) {
        delete hkvCache[url];
        throw err;
      });
    hkvCache[url] = p;
    return p;
  }

  function sanitizeVal(v, layerKey) {
    if (!Number.isFinite(v)) return NaN;
    if (layerKey && layerKey.indexOf('neige') !== -1 && (v < 0 || v >= 600)) return 0;
    return v;
  }

  function sampleHKV(hkv, u, v, layerKey) {
    if (!hkv || u < 0 || u > 1 || v < 0 || v > 1) return NaN;
    var x = Math.min(hkv.w - 1, Math.max(0, Math.round(u * (hkv.w - 1))));
    var y = Math.min(hkv.h - 1, Math.max(0, Math.round(v * (hkv.h - 1))));
    var qv = hkv.q[y * hkv.w + x];
    if (qv === 65535) return NaN;
    var val = hkv.vmin + (qv / 65534.0) * hkv.span;
    return sanitizeVal(val, layerKey);
  }

  function statsInCrop(hkv, crop, srcW, srcH, layerKey) {
    if (!hkv) return null;
    var u0 = crop.sx / srcW, u1 = (crop.sx + crop.sw) / srcW;
    var v0 = crop.sy / srcH, v1 = (crop.sy + crop.sh) / srcH;
    var x0 = Math.max(0, Math.floor(u0 * (hkv.w - 1)));
    var x1 = Math.min(hkv.w - 1, Math.ceil(u1 * (hkv.w - 1)));
    var y0 = Math.max(0, Math.floor(v0 * (hkv.h - 1)));
    var y1 = Math.min(hkv.h - 1, Math.ceil(v1 * (hkv.h - 1)));
    var min = Infinity, max = -Infinity, count = 0;
    for (var y = y0; y <= y1; y++) {
      var row = y * hkv.w;
      for (var x = x0; x <= x1; x++) {
        var qv = hkv.q[row + x];
        if (qv === 65535) continue;
        var val = sanitizeVal(hkv.vmin + (qv / 65534.0) * hkv.span, layerKey);
        if (!Number.isFinite(val)) continue;
        if (val < min) min = val;
        if (val > max) max = val;
        count++;
      }
    }
    return count ? { min: min, max: max } : null;
  }

  function formatVal(val, unit, compact) {
    if (!Number.isFinite(val)) return '';
    if (unit === '°C') return Math.round(val) + (compact ? '°' : ' °C');
    if (unit === 'km/h' || unit === 'J/kg' || unit === '%' || unit === 'hPa' || unit === 'dBZ') {
      return Math.round(val) + (compact ? '' : ' ' + unit);
    }
    var r = val >= 10 ? Math.round(val) : Math.round(val * 10) / 10;
    return r + (compact ? '' : ' ' + unit);
  }

  function formatBadge(stats, layerKey, unit) {
    if (!stats) return null;
    var text = '';
    var level = 'normal'; // normal | warn | alert
    if (unit === '°C') {
      text = Math.round(stats.min) + '° → ' + Math.round(stats.max) + '°';
      if (stats.min <= -7 || stats.max >= 38) level = 'alert';
      else if (stats.min <= -3 || stats.max >= 33) level = 'warn';
    } else {
      text = 'Max ' + formatVal(stats.max, unit, false);
      if (layerKey.indexOf('pluie') !== -1) {
        if (stats.max >= 50) level = 'alert';
        else if (stats.max >= 25) level = 'warn';
      } else if (layerKey.indexOf('rafales') !== -1) {
        if (stats.max >= 100) level = 'alert';
        else if (stats.max >= 75) level = 'warn';
      } else if (layerKey.indexOf('mucape') !== -1) {
        if (stats.max >= 1500) level = 'alert';
        else if (stats.max >= 800) level = 'warn';
      } else if (layerKey.indexOf('neige') !== -1) {
        if (stats.max >= 15) level = 'alert';
        else if (stats.max >= 3) level = 'warn';
      }
    }
    return { text: text, level: level };
  }

  // Export vertical 9:16 (1080x1920) prêt pour TikTok / Reels / Shorts
  function renderVertical916(opts, helpers) {
    var W = 1080, H = 1920;
    var canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    var ctx = canvas.getContext('2d');

    // Fond dégradé broadcast sombre
    var bg = ctx.createLinearGradient(0, 0, 0, H);
    bg.addColorStop(0, '#071126');
    bg.addColorStop(0.5, '#0a162e');
    bg.addColorStop(1, '#060a14');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    // En-tête (safe zone haute)
    if (opts.logoImg) {
      var lh = 76;
      var lw = (opts.logoImg.naturalWidth / Math.max(1, opts.logoImg.naturalHeight)) * lh;
      ctx.drawImage(opts.logoImg, (W - lw) / 2, 78, lw, lh);
    }
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#38bdf8';
    ctx.font = '800 32px -apple-system, Segoe UI, Arial, sans-serif';
    ctx.fillText(opts.zoneCfg.label.toUpperCase(), W / 2, 206);

    ctx.fillStyle = '#ffffff';
    ctx.font = '900 44px -apple-system, Segoe UI, Arial, sans-serif';
    ctx.fillText(opts.title, W / 2, 266);

    ctx.fillStyle = '#cbd5e1';
    ctx.font = '600 26px -apple-system, Segoe UI, Arial, sans-serif';
    ctx.fillText((opts.modelLabel ? opts.modelLabel + '  •  ' : '') + (opts.dayFull || opts.subtitle), W / 2, 318);

    // Carte centrée grand format (1020 x 1020 carré/vertical)
    var mapX = 30, mapY = 370, mapW = 1020, mapH = 1020;
    var srcW = opts.fondImg.naturalWidth || 2200;
    var srcH = opts.fondImg.naturalHeight || 1640;
    var baseCrop = helpers.computeCrop(opts.zoneCfg, opts.bounds, srcW, srcH);
    // Adapter le crop au ratio 1:1 sans déformer
    var cx = baseCrop.sx + baseCrop.sw / 2;
    var cy = baseCrop.sy + baseCrop.sh / 2;
    var side = Math.min(srcW, srcH, Math.max(baseCrop.sw * 0.88, baseCrop.sh));
    var crop = {
      sx: Math.max(0, Math.min(srcW - side, cx - side / 2)),
      sy: Math.max(0, Math.min(srcH - side, cy - side / 2)),
      sw: side,
      sh: side
    };

    ctx.save();
    ctx.beginPath();
    ctx.roundRect(mapX, mapY, mapW, mapH, 24);
    ctx.clip();
    ctx.drawImage(opts.fondImg, crop.sx, crop.sy, crop.sw, crop.sh, mapX, mapY, mapW, mapH);
    if (opts.dataImg) {
      ctx.globalAlpha = 0.88;
      ctx.drawImage(opts.dataImg, crop.sx, crop.sy, crop.sw, crop.sh, mapX, mapY, mapW, mapH);
      ctx.globalAlpha = 1.0;
    }
    if (opts.bordersImg) {
      ctx.drawImage(opts.bordersImg, crop.sx, crop.sy, crop.sw, crop.sh, mapX, mapY, mapW, mapH);
    }

    // Villes + valeurs chiffrées
    var cities = helpers.showCities ? helpers.getCities(opts.zoneKey) : [];
    var placed = [];
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    cities.forEach(function (c) {
      var uv = helpers.projectUV(c.lat, c.lon, opts.bounds);
      var rx = mapX + (uv.u * srcW - crop.sx) / crop.sw * mapW;
      var ry = mapY + (uv.v * srcH - crop.sy) / crop.sh * mapH;
      if (rx < mapX + 55 || rx > mapX + mapW - 55 || ry < mapY + 55 || ry > mapY + mapH - 55) return;
      for (var i = 0; i < placed.length; i++) {
        if (Math.hypot(rx - placed[i][0], ry - placed[i][1]) < 82) return;
      }
      placed.push([rx, ry]);
      var val = (helpers.showValues && opts.hkv) ? sampleHKV(opts.hkv, uv.u, uv.v, opts.layerKey) : NaN;
      ctx.beginPath();
      ctx.arc(rx, ry, 4.5, 0, Math.PI * 2);
      ctx.fillStyle = '#ffffff'; ctx.fill();
      ctx.strokeStyle = '#000000'; ctx.lineWidth = 2; ctx.stroke();

      ctx.font = '800 21px -apple-system, Segoe UI, Arial, sans-serif';
      ctx.lineWidth = 5; ctx.strokeStyle = 'rgba(0,0,0,0.9)';
      ctx.strokeText(c.name, rx, ry - 8);
      ctx.fillStyle = '#ffffff';
      ctx.fillText(c.name, rx, ry - 8);

      if (Number.isFinite(val) && (opts.unit === '°C' || val >= 0.5)) {
        var vStr = formatVal(val, opts.unit, true);
        ctx.font = '900 24px -apple-system, Segoe UI, Arial, sans-serif';
        ctx.strokeText(vStr, rx, ry + 28);
        ctx.fillStyle = '#fde047';
        ctx.fillText(vStr, rx, ry + 28);
      }
    });
    ctx.restore();

    // Bordure brillante autour de la carte
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.45)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.roundRect(mapX, mapY, mapW, mapH, 24);
    ctx.stroke();

    // Légende pro sous la carte (au-dessus de la safe zone TikTok)
    var pal = helpers.getPalette(opts.paletteKey);
    if (pal && pal.stops && pal.stops.length) {
      var lx = 80, ly = 1435, lwBar = 920, lhBar = 24;
      var grad = ctx.createLinearGradient(lx, 0, lx + lwBar, 0);
      var minV = pal.stops[0].value, maxV = pal.stops[pal.stops.length - 1].value;
      var span = Math.max(1e-6, maxV - minV);
      pal.stops.forEach(function (s) {
        grad.addColorStop(Math.max(0, Math.min(1, (s.value - minV) / span)), s.color);
      });
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.roundRect(lx, ly, lwBar, lhBar, 8);
      ctx.fill();
      var ticks = helpers.buildLegendTicks(pal, opts.unit);
      ctx.fillStyle = '#e2e8f0';
      ctx.font = '700 22px -apple-system, Segoe UI, Arial, sans-serif';
      ticks.forEach(function (t, i) {
        var frac = ticks.length > 1 ? i / (ticks.length - 1) : 0;
        ctx.textAlign = i === 0 ? 'left' : (i === ticks.length - 1 ? 'right' : 'center');
        ctx.fillText(t, lx + frac * lwBar, ly + lhBar + 32);
      });
    }

    // Badge synthèse en bas (safe zone > 300px du bord bas)
    if (opts.stats) {
      var bdg = formatBadge(opts.stats, opts.layerKey || '', opts.unit);
      if (bdg) {
        ctx.fillStyle = 'rgba(15, 23, 42, 0.9)';
        ctx.beginPath();
        ctx.roundRect(240, 1530, 600, 66, 16);
        ctx.fill();
        ctx.strokeStyle = 'rgba(56, 189, 248, 0.5)';
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.textAlign = 'center';
        ctx.fillStyle = '#fde047';
        ctx.font = '800 30px -apple-system, Segoe UI, Arial, sans-serif';
        ctx.fillText('Zone : ' + bdg.text, W / 2, 1564);
      }
    }

    ctx.textAlign = 'center';
    ctx.fillStyle = '#64748b';
    ctx.font = '600 20px -apple-system, Segoe UI, Arial, sans-serif';
    ctx.fillText('Run ' + opts.runShort + '  •  Météo-Climat Pro', W / 2, 1640);

    return canvas;
  }

  // Générateur de briefing texte 30 secondes (Token 0, 100% déterministe)
  function buildBriefing(cards, meta, helpers) {
    var byKey = {};
    cards.forEach(function (rec) {
      if (rec && rec.opts && rec.item) byKey[rec.item.layerKey || rec.item.key] = rec;
    });

    var parts = [];
    parts.push('📅 ' + meta.dayFull + ' — ' + meta.zoneLabel + ' (' + meta.modelLabel + ') :');

    var tnRec = byKey.temperature_min_24h || (cards[0] && cards[0].item && cards[0].item.key === 'temperature' ? cards[0] : null);
    var txRec = byKey.temperature_max_24h || (cards[1] && cards[1].item && cards[1].item.key === 'temperature' ? cards[1] : null);
    if (tnRec && tnRec.opts && tnRec.opts.stats && txRec && txRec.opts && txRec.opts.stats) {
      parts.push('🌡️ Températures de ' + Math.round(tnRec.opts.stats.min) + '°C à ' + Math.round(tnRec.opts.stats.max) + '°C le matin, puis ' + Math.round(txRec.opts.stats.min) + '°C à ' + Math.round(txRec.opts.stats.max) + '°C l\'après-midi.');
    }

    var rainRec = byKey.pluie_24h || byKey.pluie_cumul;
    if (rainRec && rainRec.opts && rainRec.opts.stats) {
      var rmax = Math.round(rainRec.opts.stats.max);
      parts.push(rmax >= 1 ? ('🌧️ Pluie : cumuls jusqu\'à ' + rmax + ' mm localement.') : '☀️ Temps globalement sec (cumuls < 1 mm).');
    }

    var gustRec = byKey.rafales_max_24h || byKey.rafales_cumul;
    if (gustRec && gustRec.opts && gustRec.opts.stats) {
      parts.push('💨 Vent : rafales jusqu\'à ' + Math.round(gustRec.opts.stats.max) + ' km/h.');
    }

    var snowRec = byKey.neige_24h || byKey.neige_au_sol;
    if (snowRec && snowRec.opts && snowRec.opts.stats && snowRec.opts.stats.max >= 1) {
      parts.push('🌨️ Neige : jusqu\'à ' + Math.round(snowRec.opts.stats.max) + ' cm sur les reliefs/zones exposées.');
    }

    // Top 4 villes de la zone (Tx ou Température)
    var cityRec = txRec || tnRec;
    if (cityRec && cityRec.opts && cityRec.opts.hkv) {
      var cities = helpers.getCities(meta.zoneKey).slice(0, 6);
      var samples = [];
      cities.forEach(function (c) {
        var uv = helpers.projectUV(c.lat, c.lon, cityRec.opts.bounds);
        var v = sampleHKV(cityRec.opts.hkv, uv.u, uv.v, 'temperature');
        if (Number.isFinite(v)) samples.push(c.name + ' ' + Math.round(v) + '°');
      });
      if (samples.length) parts.push('📍 Villes (Tx) : ' + samples.slice(0, 5).join(' · ') + '.');
    }

    return parts.join(' ');
  }

  global.SyntheseV2 = {
    fetchHKV: fetchHKV,
    sampleHKV: sampleHKV,
    statsInCrop: statsInCrop,
    formatVal: formatVal,
    formatBadge: formatBadge,
    renderVertical916: renderVertical916,
    buildBriefing: buildBriefing
  };
})(window);
