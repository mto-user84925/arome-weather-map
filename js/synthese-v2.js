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
      var dW = opts.dataImg.naturalWidth || opts.dataImg.width || srcW;
      var dH = opts.dataImg.naturalHeight || opts.dataImg.height || srcH;
      var rxD = dW / srcW, ryD = dH / srcH;
      ctx.globalAlpha = 0.88;
      ctx.drawImage(opts.dataImg, crop.sx * rxD, crop.sy * ryD, crop.sw * rxD, crop.sh * ryD, mapX, mapY, mapW, mapH);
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

  // Habillage d'antenne officiel identique au téléchargement de la carte principale (composeCaptureCanvas)
  function drawBroadcastOverlay(ctx, W, H, opts, helpers) {
    var s = W / 2200; // Echelle proportionnelle (2200x1640 natif, 960x716 GIF, etc.)
    var margin = Math.round(24 * s);

    // 1. Logo en haut à droite avec ombre portée
    ctx.save();
    if (opts.logoImg) {
      var logoH = Math.round(150 * s);
      var logoW = (opts.logoImg.naturalWidth / Math.max(1, opts.logoImg.naturalHeight)) * logoH;
      var maxLogoW = Math.round(420 * s);
      if (logoW > maxLogoW) { logoW = maxLogoW; logoH = logoW * (opts.logoImg.naturalHeight / Math.max(1, opts.logoImg.naturalWidth)); }
      ctx.shadowColor = 'rgba(0, 0, 0, 0.85)';
      ctx.shadowBlur = Math.round(12 * s);
      ctx.shadowOffsetX = Math.round(2 * s);
      ctx.shadowOffsetY = Math.round(2 * s);
      ctx.drawImage(opts.logoImg, W - logoW - margin, margin, logoW, logoH);
    }
    ctx.restore();

    // 2. Cartouche d'antenne flottant en haut à gauche (bordure cyan arrondie)
    var paramTitle = opts.title + (opts.unit && opts.title.indexOf(opts.unit) === -1 ? ' (' + opts.unit + ')' : '');
    var modelAndRun = (opts.modelLabel || 'AROME HD') + (opts.zoneCfg ? ' • ' + opts.zoneCfg.label : '') + (opts.runShort ? ' • Run ' + opts.runShort.slice(11, 16) + 'Z' : '');
    var dateText = opts.dayFull || opts.subtitle || '';

    var f1 = Math.max(14, Math.round(36 * s));
    var f2 = Math.max(11, Math.round(25 * s));
    var f3 = Math.max(13, Math.round(32 * s));
    ctx.font = '700 ' + f1 + 'px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    var w1 = ctx.measureText(paramTitle).width;
    ctx.font = '700 ' + f2 + 'px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    var w2 = ctx.measureText(modelAndRun).width;
    ctx.font = '800 ' + f3 + 'px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    var w3 = ctx.measureText(dateText).width;

    var padX = Math.round(24 * s);
    var bannerW = Math.min(Math.round(W * 0.68), Math.max(w1, w2, w3) + padX * 2);
    var bannerH = Math.round(168 * s);

    ctx.save();
    ctx.fillStyle = 'rgba(7, 11, 20, 0.92)';
    ctx.beginPath();
    if (typeof ctx.roundRect === 'function') ctx.roundRect(margin, margin, bannerW, bannerH, Math.round(16 * s));
    else ctx.rect(margin, margin, bannerW, bannerH);
    ctx.fill();
    ctx.strokeStyle = 'rgba(0, 210, 255, 0.8)';
    ctx.lineWidth = Math.max(1.5, 3 * s);
    ctx.stroke();

    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = '#ffffff';
    ctx.font = '700 ' + f1 + 'px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.fillText(paramTitle, margin + padX, margin + Math.round(48 * s));

    ctx.fillStyle = '#00d2ff';
    ctx.font = '700 ' + f2 + 'px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.fillText(modelAndRun, margin + padX, margin + Math.round(88 * s));

    ctx.fillStyle = '#ffffff';
    ctx.font = '800 ' + f3 + 'px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.fillText(dateText, margin + padX, margin + Math.round(138 * s));
    ctx.restore();

    // 3. Légende colorimétrique officielle CENTRÉE en bas (bordure cyan arrondie)
    var pal = helpers.getPalette(opts.paletteKey);
    if (pal && pal.stops && pal.stops.length) {
      var legendW = Math.round(1060 * s);
      var legendH = Math.round(92 * s);
      var legendX = Math.round((W - legendW) / 2);
      var legendY = H - legendH - margin;
      var boxPad = Math.round(20 * s);

      ctx.save();
      ctx.fillStyle = 'rgba(7, 11, 20, 0.94)';
      ctx.beginPath();
      if (typeof ctx.roundRect === 'function') ctx.roundRect(legendX - boxPad, legendY - Math.round(8 * s), legendW + boxPad * 2, legendH + Math.round(16 * s), Math.round(16 * s));
      else ctx.rect(legendX - boxPad, legendY - Math.round(8 * s), legendW + boxPad * 2, legendH + Math.round(16 * s));
      ctx.fill();
      ctx.strokeStyle = 'rgba(0, 210, 255, 0.7)';
      ctx.lineWidth = Math.max(1.2, 2.5 * s);
      ctx.stroke();

      var barY = legendY + Math.round(12 * s);
      var barH = Math.max(8, Math.round(26 * s));
      var grad = ctx.createLinearGradient(legendX, 0, legendX + legendW, 0);
      var low = (pal.transparent_below !== null && pal.transparent_below !== undefined) ? pal.transparent_below : pal.stops[0].value;
      var maxV = pal.stops[pal.stops.length - 1].value;
      var span = Math.max(1e-6, maxV - low);
      if (pal.transparent_below !== null && pal.transparent_below !== undefined) grad.addColorStop(0, 'rgba(0,0,0,0)');
      pal.stops.forEach(function (st) {
        grad.addColorStop(Math.max(0, Math.min(1, (st.value - low) / span)), st.color);
      });
      ctx.fillStyle = grad;
      ctx.beginPath();
      if (typeof ctx.roundRect === 'function') ctx.roundRect(legendX, barY, legendW, barH, Math.round(6 * s));
      else ctx.rect(legendX, barY, legendW, barH);
      ctx.fill();

      var ticks = helpers.buildLegendTicks(pal, opts.unit);
      ctx.fillStyle = '#f8fafc';
      ctx.font = '700 ' + Math.max(11, Math.round(24 * s)) + 'px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
      ctx.textBaseline = 'top';
      ticks.forEach(function (t, i) {
        var frac = ticks.length > 1 ? i / (ticks.length - 1) : 0;
        ctx.textAlign = i === 0 ? 'left' : (i === ticks.length - 1 ? 'right' : 'center');
        ctx.fillText(t, legendX + frac * legendW, barY + barH + Math.round(12 * s));
      });
      ctx.restore();
    }
  }

  function hexToRgb(hex) {
    var h = String(hex || '#000000').replace('#', '');
    if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
    var n = parseInt(h, 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }

  // Rendu d'une grille float32 (w x h) en canvas RGBA avec la palette officielle
  function renderGridToCanvas(grid, w, h, palette) {
    var c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    var ctx = c.getContext('2d');
    var imgData = ctx.createImageData(w, h);
    var dst = imgData.data;
    var stops = (palette && palette.stops && palette.stops.length) ? palette.stops : [{ value: 0, color: '#38bdf8' }, { value: 30, color: '#ef4444' }];
    var rgbs = stops.map(function (s) { return hexToRgb(s.color); });
    var vals = stops.map(function (s) { return s.value; });
    var tb = (palette && palette.transparent_below !== null && palette.transparent_below !== undefined) ? palette.transparent_below : null;
    var nStops = stops.length;

    for (var i = 0; i < grid.length; i++) {
      var v = grid[i];
      if (!Number.isFinite(v)) continue;
      if (tb !== null && v < tb) continue;
      var p = i * 4;
      if (v <= vals[0]) {
        dst[p] = rgbs[0][0]; dst[p + 1] = rgbs[0][1]; dst[p + 2] = rgbs[0][2]; dst[p + 3] = 255;
        continue;
      }
      if (v >= vals[nStops - 1]) {
        var last = rgbs[nStops - 1];
        dst[p] = last[0]; dst[p + 1] = last[1]; dst[p + 2] = last[2]; dst[p + 3] = 255;
        continue;
      }
      var idx = 0;
      while (idx < nStops - 2 && v > vals[idx + 1]) idx++;
      var span = Math.max(1e-6, vals[idx + 1] - vals[idx]);
      var t = (v - vals[idx]) / span;
      var c0 = rgbs[idx], c1 = rgbs[idx + 1];
      dst[p]     = Math.round(c0[0] + t * (c1[0] - c0[0]));
      dst[p + 1] = Math.round(c0[1] + t * (c1[1] - c0[1]));
      dst[p + 2] = Math.round(c0[2] + t * (c1[2] - c0[2]));
      dst[p + 3] = 255;
    }
    ctx.putImageData(imgData, 0, 0);
    return c;
  }

  // Synthèse exacte sur toutes les heures d'un jour AROME (mode: 'min' | 'max' | 'diff')
  function buildDailyComposite(steps, layerKey, mode, palette, baseUrl, prevStep) {
    var urls = [];
    if (mode === 'diff') {
      var endStep = steps[steps.length - 1];
      var startStep = prevStep || steps[0];
      var uEnd = endStep && endStep.probes ? endStep.probes[layerKey] : null;
      var uStart = (prevStep && prevStep.probes) ? prevStep.probes[layerKey] : null;
      if (!uEnd) return Promise.reject(new Error('Sonde absente'));
      var reqs = [fetchHKV(baseUrl + uEnd), uStart ? fetchHKV(baseUrl + uStart).catch(function () { return null; }) : Promise.resolve(null)];
      return Promise.all(reqs).then(function (res) {
        var hEnd = res[0], hStart = res[1];
        var w = hEnd.w, h = hEnd.h, n = w * h;
        var out = new Float32Array(n);
        var vmin = Infinity, vmax = -Infinity;
        for (var i = 0; i < n; i++) {
          var qe = hEnd.q[i];
          if (qe === 65535) { out[i] = NaN; continue; }
          var ve = hEnd.vmin + (qe / 65534.0) * hEnd.span;
          var vs = 0;
          if (hStart && hStart.q[i] !== 65535) vs = hStart.vmin + (hStart.q[i] / 65534.0) * hStart.span;
          var d = Math.max(0, ve - vs);
          out[i] = d;
          if (d < vmin) vmin = d;
          if (d > vmax) vmax = d;
        }
        return finalizeComposite(out, w, h, vmin, vmax, palette);
      });
    }

    steps.forEach(function (s) {
      if (s && s.probes && s.probes[layerKey]) urls.push(baseUrl + s.probes[layerKey]);
    });
    if (!urls.length) return Promise.reject(new Error('Sondes absentes pour ' + layerKey));

    return Promise.all(urls.map(function (u) { return fetchHKV(u).catch(function () { return null; }); }))
      .then(function (hkvs) {
        var valid = hkvs.filter(Boolean);
        if (!valid.length) throw new Error('Aucune sonde valide');
        var w = valid[0].w, h = valid[0].h, n = w * h;
        var out = new Float32Array(n);
        var isMin = mode === 'min';
        for (var i = 0; i < n; i++) out[i] = isMin ? Infinity : -Infinity;
        valid.forEach(function (hk) {
          if (hk.w !== w || hk.h !== h) return;
          for (var i = 0; i < n; i++) {
            var qv = hk.q[i];
            if (qv === 65535) continue;
            var val = sanitizeVal(hk.vmin + (qv / 65534.0) * hk.span, layerKey);
            if (!Number.isFinite(val)) continue;
            if (isMin ? (val < out[i]) : (val > out[i])) out[i] = val;
          }
        });
        var vmin = Infinity, vmax = -Infinity;
        for (var i = 0; i < n; i++) {
          if (!Number.isFinite(out[i])) { out[i] = NaN; continue; }
          if (out[i] < vmin) vmin = out[i];
          if (out[i] > vmax) vmax = out[i];
        }
        return finalizeComposite(out, w, h, vmin, vmax, palette);
      });
  }

  function finalizeComposite(out, w, h, vmin, vmax, palette) {
    if (!Number.isFinite(vmin)) { vmin = 0; vmax = 1; }
    var span = (vmax - vmin) || 1.0;
    var q = new Uint16Array(w * h);
    for (var i = 0; i < out.length; i++) {
      q[i] = Number.isFinite(out[i]) ? Math.round(Math.max(0, Math.min(1, (out[i] - vmin) / span)) * 65534) : 65535;
    }
    var hkv = { w: w, h: h, vmin: vmin, vmax: vmax, span: span, q: q };
    var canvas = renderGridToCanvas(out, w, h, palette);
    return { canvas: canvas, hkv: hkv };
  }

  // ── Moteur Lignes TV & Cartouches de zones (Marching Squares + Chaikin sur HKV1) ──
  function _tvThresholds(layerKey, unit, vmin, vmax) {
    var lk = String(layerKey || '').toLowerCase();
    if (unit === '°C' || lk.indexOf('temp') !== -1 || lk.indexOf('rosee') !== -1) {
      var step = (vmax - vmin) > 18 ? 4 : 2;
      var out = [];
      for (var t = Math.ceil(vmin / step) * step; t <= vmax; t += step) out.push(t);
      return { levels: out, step: step, kind: 'temp' };
    }
    if (lk.indexOf('pluie') !== -1 || lk.indexOf('precip') !== -1) {
      return { levels: [1, 5, 10, 20, 40, 70, 100], step: 10, kind: 'rain' };
    }
    if (lk.indexOf('rafale') !== -1 || lk.indexOf('vent') !== -1) {
      return { levels: [40, 60, 80, 100, 120, 140], step: 20, kind: 'wind' };
    }
    if (lk.indexOf('neige') !== -1) {
      return { levels: [1, 5, 15, 30, 60], step: 5, kind: 'snow' };
    }
    if (lk.indexOf('mucape') !== -1) {
      return { levels: [400, 1000, 1800, 2800], step: 600, kind: 'cape' };
    }
    if (lk.indexOf('pression') !== -1) {
      var ps = [];
      for (var p = 960; p <= 1044; p += 4) ps.push(p);
      return { levels: ps, step: 4, kind: 'pres' };
    }
    return { levels: [], step: 10, kind: 'other' };
  }

  function _chainSegments(segs) {
    if (!segs.length) return [];
    var used = new Uint8Array(segs.length);
    var polys = [];
    var eps = 1e-3;
    function eq(a, b) { return Math.abs(a[0] - b[0]) < eps && Math.abs(a[1] - b[1]) < eps; }
    for (var i = 0; i < segs.length; i++) {
      if (used[i]) continue;
      used[i] = 1;
      var poly = [segs[i][0], segs[i][1]];
      var grew = true;
      while (grew) {
        grew = false;
        for (var j = 0; j < segs.length; j++) {
          if (used[j]) continue;
          var s = segs[j];
          if (eq(poly[poly.length - 1], s[0])) { poly.push(s[1]); used[j] = 1; grew = true; }
          else if (eq(poly[poly.length - 1], s[1])) { poly.push(s[0]); used[j] = 1; grew = true; }
          else if (eq(poly[0], s[1])) { poly.unshift(s[0]); used[j] = 1; grew = true; }
          else if (eq(poly[0], s[0])) { poly.unshift(s[1]); used[j] = 1; grew = true; }
        }
      }
      polys.push(poly);
    }
    return polys;
  }

  function _chaikin(pts, iters) {
    var cur = pts;
    for (var k = 0; k < iters; k++) {
      if (cur.length < 3) break;
      var nxt = [cur[0]];
      for (var i = 0; i < cur.length - 1; i++) {
        var a = cur[i], b = cur[i + 1];
        nxt.push([0.75 * a[0] + 0.25 * b[0], 0.75 * a[1] + 0.25 * b[1]]);
        nxt.push([0.25 * a[0] + 0.75 * b[0], 0.25 * a[1] + 0.75 * b[1]]);
      }
      nxt.push(cur[cur.length - 1]);
      cur = nxt;
    }
    return cur;
  }

  // Cache masque terre (mask_france.png) pour masquer 100% de la mer sur les Lignes TV
  var _landMaskCache = {};
  function loadLandMask(url) {
    if (_landMaskCache[url]) return _landMaskCache[url];
    var p = new Promise(function (resolve) {
      var img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = function () {
        try {
          var c = document.createElement('canvas');
          c.width = 220; c.height = 164;
          var cx = c.getContext('2d', { willReadFrequently: true });
          cx.drawImage(img, 0, 0, 220, 164);
          var d = cx.getImageData(0, 0, 220, 164).data;
          var m = new Uint8Array(220 * 164);
          for (var i = 0; i < 220 * 164; i++) m[i] = d[i * 4] > 128 ? 1 : 0;
          resolve({ w: 220, h: 164, data: m });
        } catch (e) { resolve(null); }
      };
      img.onerror = function () { resolve(null); };
      img.src = url;
    });
    _landMaskCache[url] = p;
    return p;
  }

  function drawTvLinesFromHKV(ctx, hkv, crop, srcW, srcH, dstX, dstY, dstW, dstH, layerKey, unit, landMask) {
    if (!ctx || !hkv || !hkv.w || !hkv.h) return;
    // Grille broadcast 110x82 identique au moteur GFS/ARPEGE
    var gw = 110, gh = 82;
    var grid = new Float32Array(gw * gh);
    var valid = new Uint8Array(gw * gh);
    var vmin = Infinity, vmax = -Infinity;
    for (var y = 0; y < gh; y++) {
      var v = (crop.sy + (y / (gh - 1)) * crop.sh) / srcH;
      for (var x = 0; x < gw; x++) {
        var u = (crop.sx + (x / (gw - 1)) * crop.sw) / srcW;
        var idx = y * gw + x;
        if (landMask && landMask.data) {
          var mx = Math.min(landMask.w - 1, Math.max(0, Math.round(u * (landMask.w - 1))));
          var my = Math.min(landMask.h - 1, Math.max(0, Math.round(v * (landMask.h - 1))));
          if (!landMask.data[my * landMask.w + mx]) continue;
        }
        var val = sampleHKV(hkv, u, v, layerKey);
        if (Number.isFinite(val)) {
          grid[idx] = val; valid[idx] = 1;
          if (val < vmin) vmin = val;
          if (val > vmax) vmax = val;
        }
      }
    }
    if (!Number.isFinite(vmin) || vmax - vmin < 0.5) return;

    // Lissage 3x3 (6 passes sur terre uniquement -> grandes courbes TV propres sans îlots)
    var buf = new Float32Array(gw * gh);
    for (var pass = 0; pass < 6; pass++) {
      for (var gy = 0; gy < gh; gy++) {
        for (var gx = 0; gx < gw; gx++) {
          var gi = gy * gw + gx;
          if (!valid[gi]) { buf[gi] = NaN; continue; }
          var sum = 0, cnt = 0;
          for (var dy = -1; dy <= 1; dy++) {
            var ny = gy + dy; if (ny < 0 || ny >= gh) continue;
            for (var dx = -1; dx <= 1; dx++) {
              var nx = gx + dx; if (nx < 0 || nx >= gw) continue;
              var ni = ny * gw + nx;
              if (valid[ni]) { sum += grid[ni]; cnt++; }
            }
          }
          buf[gi] = cnt ? (sum / cnt) : grid[gi];
        }
      }
      grid.set(buf);
    }

    var cfg = _tvThresholds(layerKey, unit, vmin, vmax);
    if (!cfg.levels.length) return;

    function interp(a, b, lv) {
      var d = b - a;
      return Math.abs(d) < 1e-6 ? 0.5 : Math.max(0, Math.min(1, (lv - a) / d));
    }

    var visL = Math.max(dstX, 0);
    var visT = Math.max(dstY, 0);
    var visR = Math.min(dstX + dstW, ctx.canvas ? ctx.canvas.width : (dstX + dstW));
    var visB = Math.min(dstY + dstH, ctx.canvas ? ctx.canvas.height : (dstY + dstH));
    var visW = Math.max(1, visR - visL);
    var visH = Math.max(1, visB - visT);
    var s = visW / 2200.0;
    ctx.save();
    ctx.beginPath();
    ctx.rect(visL, visT, visW, visH);
    ctx.clip();

    // 1. Tracé vectoriel broadcast identique GFS/ARPEGE (trait blanc épais 7px + ombre noire forte)
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = Math.max(2.6, 7.2 * s);
    ctx.shadowColor = 'rgba(0, 0, 0, 0.85)';
    ctx.shadowBlur = Math.max(5, 12.0 * s);
    ctx.shadowOffsetX = 3.2 * s;
    ctx.shadowOffsetY = 3.2 * s;

    var minLen = cfg.kind === 'rain' ? 6 : (cfg.kind === 'wind' ? 8 : 14);
    var minSpan = cfg.kind === 'rain' ? 4 : (cfg.kind === 'wind' ? 5 : 9);

    cfg.levels.forEach(function (lv) {
      if (lv <= vmin || lv >= vmax) return;
      var segs = [];
      for (var y = 0; y < gh - 1; y++) {
        for (var x = 0; x < gw - 1; x++) {
          var i0 = y * gw + x, i1 = i0 + 1, i2 = i0 + gw + 1, i3 = i0 + gw;
          if (!valid[i0] || !valid[i1] || !valid[i2] || !valid[i3]) continue;
          var tl = grid[i0], tr = grid[i1], br = grid[i2], bl = grid[i3];
          var c = (tl >= lv ? 8 : 0) | (tr >= lv ? 4 : 0) | (br >= lv ? 2 : 0) | (bl >= lv ? 1 : 0);
          if (c === 0 || c === 15) continue;
          var tp = [x + interp(tl, tr, lv), y];
          var rp = [x + 1, y + interp(tr, br, lv)];
          var bp = [x + interp(bl, br, lv), y + 1];
          var lp = [x, y + interp(tl, bl, lv)];
          if (c === 1 || c === 14) segs.push([lp, bp]);
          else if (c === 2 || c === 13) segs.push([bp, rp]);
          else if (c === 3 || c === 12) segs.push([lp, rp]);
          else if (c === 4 || c === 11) segs.push([tp, rp]);
          else if (c === 5) { segs.push([lp, tp]); segs.push([bp, rp]); }
          else if (c === 6 || c === 9) segs.push([tp, bp]);
          else if (c === 7 || c === 8) segs.push([lp, tp]);
          else if (c === 10) { segs.push([lp, bp]); segs.push([tp, rp]); }
        }
      }
      var polys = _chainSegments(segs);
      polys.forEach(function (poly) {
        if (poly.length < minLen) return;
        var minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
        for (var k = 0; k < poly.length; k++) {
          if (poly[k][0] < minX) minX = poly[k][0]; if (poly[k][0] > maxX) maxX = poly[k][0];
          if (poly[k][1] < minY) minY = poly[k][1]; if (poly[k][1] > maxY) maxY = poly[k][1];
        }
        if (Math.max(maxX - minX, maxY - minY) < minSpan) return;
        var sp = _chaikin(poly, 4);
        ctx.beginPath();
        for (var k2 = 0; k2 < sp.length; k2++) {
          var px = dstX + (sp[k2][0] / (gw - 1)) * dstW;
          var py = dstY + (sp[k2][1] / (gh - 1)) * dstH;
          if (k2 === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
        }
        ctx.stroke();
      });
    });

    // 2. Composantes connexes par bande de valeurs -> 1 cartouche TV centré au cœur de chaque vraie zone !
    var activeLevels = cfg.levels.filter(function (lv) { return lv > vmin && lv < vmax; });
    var bands = [];
    if (!activeLevels.length) {
      bands.push({ low: vmin, high: vmax + 1, type: 'single' });
    } else {
      bands.push({ low: -1e9, high: activeLevels[0], type: 'min' });
      for (var bi = 0; bi < activeLevels.length - 1; bi++) {
        bands.push({ low: activeLevels[bi], high: activeLevels[bi + 1], type: 'mid' });
      }
      bands.push({ low: activeLevels[activeLevels.length - 1], high: 1e9, type: 'max' });
    }

    var bandId = new Int16Array(gw * gh);
    bandId.fill(-1);
    for (var i = 0; i < gw * gh; i++) {
      if (!valid[i]) continue;
      var valI = grid[i];
      for (var b = 0; b < bands.length; b++) {
        if (valI >= bands[b].low && valI < bands[b].high) { bandId[i] = b; break; }
      }
    }

    // Vérifie qu'un point (px, py) est bien dans la zone visible et hors des bandeaux TV (cartouche, logo, légende)
    function isSafeUiPoint(px, py, halfW, halfH) {
      var mX = halfW + Math.max(12, 22 * s);
      var mY = halfH + Math.max(12, 22 * s);
      if (px < visL + mX || px > visR - mX || py < visT + mY || py > visB - mY) return false;
      // Cartouche titre haut-gauche
      if (px - halfW < visL + visW * 0.36 && py - halfH < visT + visH * 0.14) return false;
      // Logo haut-droite
      if (px + halfW > visR - visW * 0.22 && py - halfH < visT + visH * 0.13) return false;
      // Légende basse centrée
      if (px + halfW > visL + visW * 0.20 && px - halfW < visR - visW * 0.20 && py + halfH > visB - visH * 0.13) return false;
      return true;
    }

    var fontSize = Math.max(12, Math.round(36 * s));
    ctx.font = 'bold ' + fontSize + 'px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
    var padX = Math.max(10, 18 * s);
    var padY = Math.max(6, 11 * s);
    var rad = Math.max(6, 12 * s);

    var visited = new Uint8Array(gw * gh);
    var candidates = [];
    var queue = new Int32Array(gw * gh);
    for (var sy = 0; sy < gh; sy++) {
      for (var sx = 0; sx < gw; sx++) {
        var si = sy * gw + sx;
        var bid = bandId[si];
        if (bid < 0 || visited[si]) continue;
        // Flood-fill BFS
        var head = 0, tail = 0;
        queue[tail++] = si;
        visited[si] = 1;
        var sumX = 0, sumY = 0, sumV = 0, cntC = 0;
        var ptsC = [];
        while (head < tail) {
          var cur = queue[head++];
          var cx = cur % gw, cy = (cur - cx) / gw;
          sumX += cx; sumY += cy; sumV += grid[cur]; cntC++;
          ptsC.push(cur);
          var nbs = [cur - 1, cur + 1, cur - gw, cur + gw];
          for (var ni = 0; ni < 4; ni++) {
            var nb = nbs[ni];
            if (nb < 0 || nb >= gw * gh || visited[nb] || bandId[nb] !== bid) continue;
            var nbx = nb % gw;
            if (Math.abs(nbx - cx) > 1) continue;
            visited[nb] = 1;
            queue[tail++] = nb;
          }
        }
        if (cntC < (cfg.kind === 'rain' ? 18 : 35)) continue;
        var meanX = sumX / cntC, meanY = sumY / cntC, meanV = sumV / cntC;
        if ((cfg.kind === 'rain' && meanV < 1.0) || (cfg.kind === 'snow' && meanV < 1.0) || (cfg.kind === 'wind' && meanV < 40) || (cfg.kind === 'cape' && meanV < 300)) continue;

        var bnd = bands[bid];
        var lbl = '';
        if (cfg.kind === 'temp') {
          if (bnd.type === 'min') { var t1 = Math.round(bnd.high); lbl = (t1 - cfg.step) + ' à ' + t1 + ' °C'; }
          else if (bnd.type === 'max') { var t0 = Math.round(bnd.low); lbl = t0 + ' à ' + (t0 + cfg.step) + ' °C'; }
          else if (bnd.type === 'single') { var ts = Math.floor(meanV / cfg.step) * cfg.step; lbl = ts + ' à ' + (ts + cfg.step) + ' °C'; }
          else { lbl = Math.round(bnd.low) + ' à ' + Math.round(bnd.high) + ' °C'; }
        } else if (cfg.kind === 'rain') {
          lbl = (bnd.type === 'max' ? ('> ' + Math.round(bnd.low)) : (bnd.type === 'min' ? ('< ' + Math.round(bnd.high)) : (Math.round(bnd.low) + ' à ' + Math.round(bnd.high)))) + ' mm';
        } else if (cfg.kind === 'wind') {
          lbl = (bnd.type === 'max' ? ('> ' + Math.round(bnd.low)) : (bnd.type === 'min' ? ('< ' + Math.round(bnd.high)) : (Math.round(bnd.low) + ' à ' + Math.round(bnd.high)))) + ' km/h';
        } else if (cfg.kind === 'snow') {
          lbl = (bnd.type === 'max' ? ('> ' + Math.round(bnd.low)) : (bnd.type === 'min' ? ('< ' + Math.round(bnd.high)) : (Math.round(bnd.low) + ' à ' + Math.round(bnd.high)))) + ' cm';
        } else if (cfg.kind === 'cape') {
          lbl = Math.round(meanV / 100) * 100 + ' J/kg';
        } else if (cfg.kind === 'pres') {
          lbl = Math.round(meanV) + ' hPa';
        }
        if (!lbl) continue;

        var twC = ctx.measureText(lbl).width;
        var bwC = Math.max(Math.round(145 * s), twC + padX * 2);
        var bhC = fontSize + padY * 2;
        // Choisir le pixel réel de la zone le plus proche du barycentre qui est dans la zone sûre visible
        var bestIdx = -1, bestD = Infinity;
        for (var pi2 = 0; pi2 < ptsC.length; pi2++) {
          var pIdx = ptsC[pi2];
          var px0 = pIdx % gw, py0 = (pIdx - px0) / gw;
          var cpx = dstX + (px0 / (gw - 1)) * dstW;
          var cpy = dstY + (py0 / (gh - 1)) * dstH;
          if (!isSafeUiPoint(cpx, cpy, bwC / 2, bhC / 2)) continue;
          var dd = (px0 - meanX) * (px0 - meanX) + (py0 - meanY) * (py0 - meanY);
          if (dd < bestD) { bestD = dd; bestIdx = pIdx; }
        }
        if (bestIdx >= 0) {
          var bxG = bestIdx % gw, byG = (bestIdx - bxG) / gw;
          candidates.push({
            x: dstX + (bxG / (gw - 1)) * dstW,
            y: dstY + (byG / (gh - 1)) * dstH,
            bw: bwC, bh: bhC, lbl: lbl, size: cntC
          });
        }
      }
    }

    // Tri par taille de zone décroissante + rendu style cartouche TV GFS/ARPEGE
    candidates.sort(function (a, b) { return b.size - a.size; });
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.shadowColor = 'rgba(0, 0, 0, 0.78)';
    ctx.shadowBlur = Math.max(5, 10 * s);
    ctx.shadowOffsetX = 3 * s;
    ctx.shadowOffsetY = 3 * s;

    var occupied = [];
    var padBox = Math.max(10, 16 * s);
    for (var ci = 0; ci < candidates.length && occupied.length < 14; ci++) {
      var cand = candidates[ci];
      var bw = cand.bw, bh = cand.bh;
      var rect = { l: cand.x - bw / 2 - padBox, r: cand.x + bw / 2 + padBox, t: cand.y - bh / 2 - padBox, b: cand.y + bh / 2 + padBox };
      var clash = false;
      for (var oi = 0; oi < occupied.length; oi++) {
        var o = occupied[oi];
        if (rect.l < o.r && rect.r > o.l && rect.t < o.b && rect.b > o.t) { clash = true; break; }
      }
      if (clash) continue;
      occupied.push(rect);

      ctx.fillStyle = 'rgba(19, 23, 34, 0.94)';
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = Math.max(1.5, 2.6 * s);
      ctx.beginPath();
      if (typeof ctx.roundRect === 'function') ctx.roundRect(cand.x - bw / 2, cand.y - bh / 2, bw, bh, rad);
      else ctx.rect(cand.x - bw / 2, cand.y - bh / 2, bw, bh);
      ctx.fill();
      ctx.stroke();

      ctx.save();
      ctx.shadowColor = 'transparent';
      ctx.fillStyle = '#ffffff';
      ctx.fillText(cand.lbl, cand.x, cand.y + 1);
      ctx.restore();
    }
    ctx.restore();
  }

  global.SyntheseV2 = {
    fetchHKV: fetchHKV,
    sampleHKV: sampleHKV,
    statsInCrop: statsInCrop,
    formatVal: formatVal,
    formatBadge: formatBadge,
    drawBroadcastOverlay: drawBroadcastOverlay,
    renderVertical916: renderVertical916,
    buildBriefing: buildBriefing,
    buildDailyComposite: buildDailyComposite,
    loadLandMask: loadLandMask,
    drawTvLinesFromHKV: drawTvLinesFromHKV
  };
})(window);
