import { escapeHtml } from './toast.js';

/**
 * Thư viện vẽ biểu đồ SVG thuần chuẩn LexisEdu Design System:
 * - Không phụ thuộc thư viện CDN ngoài, chạy offline 100%, in PDF sắc nét.
 * - Chỉ nhận dữ liệu đã tính sẵn từ ReportService (giữ chuẩn 3 lớp).
 */
export function renderRadar4SkillsSvg(
  { listening = 0, speaking = 0, reading = 0, writing = 0, maxScore = 10 },
  { primaryLabel = 'Phạm vi đang chọn', comparison = null } = {}
) {
  const cx = 180;
  const cy = 148;
  const radius = 92;
  const clamp = (v) => Math.max(0, Math.min(maxScore, Number(v) || 0));

  const axes = [
    { key: 'Reading', value: clamp(reading), dx: 0, dy: -1, lx: cx, ly: cy - radius - 16, anchor: 'middle' },
    { key: 'Listening', value: clamp(listening), dx: 1, dy: 0, lx: cx + radius + 12, ly: cy + 4, anchor: 'start' },
    { key: 'Speaking', value: clamp(speaking), dx: 0, dy: 1, lx: cx, ly: cy + radius + 24, anchor: 'middle' },
    { key: 'Writing', value: clamp(writing), dx: -1, dy: 0, lx: cx - radius - 12, ly: cy + 4, anchor: 'end' },
  ];

  const rings = [0.25, 0.5, 0.75, 1];
  const ringPolygons = rings
    .map((ratio) => {
      const r = radius * ratio;
      const pts = axes.map((a) => `${(cx + a.dx * r).toFixed(1)},${(cy + a.dy * r).toFixed(1)}`).join(' ');
      const tickLabel = (maxScore * ratio).toFixed(ratio === 1 ? 0 : 1);
      return `
        <polygon points="${pts}" fill="none" stroke="#D0D9DB" stroke-width="1" />
        <text x="${cx + 4}" y="${(cy - r + 10).toFixed(1)}" font-family="Fira Code, monospace" font-size="10" fill="#5A6365">${tickLabel}</text>
      `;
    })
    .join('');

  const axisLines = axes
    .map((a) => {
      const x2 = (cx + a.dx * radius).toFixed(1);
      const y2 = (cy + a.dy * radius).toFixed(1);
      return `<line x1="${cx}" y1="${cy}" x2="${x2}" y2="${y2}" stroke="#D0D9DB" stroke-width="1" />`;
    })
    .join('');

  const dataCoords = axes.map((a) => {
    const r = (a.value / maxScore) * radius;
    return {
      ...a,
      px: Number((cx + a.dx * r).toFixed(1)),
      py: Number((cy + a.dy * r).toFixed(1)),
    };
  });
  const dataPointsStr = dataCoords.map((p) => `${p.px},${p.py}`).join(' ');

  let comparisonPolygonHtml = '';
  let comparisonLegendHtml = '';
  if (comparison) {
    const cmpValues = {
      Reading: clamp(comparison.reading),
      Listening: clamp(comparison.listening),
      Speaking: clamp(comparison.speaking),
      Writing: clamp(comparison.writing),
    };
    const cmpCoords = axes.map((a) => {
      const val = cmpValues[a.key];
      const r = (val / maxScore) * radius;
      return {
        key: a.key,
        val,
        px: Number((cx + a.dx * r).toFixed(1)),
        py: Number((cy + a.dy * r).toFixed(1)),
      };
    });
    const cmpPointsStr = cmpCoords.map((p) => `${p.px},${p.py}`).join(' ');
    const cmpCircles = cmpCoords
      .map(
        (p) => `
        <circle cx="${p.px}" cy="${p.py}" r="3.5" fill="#FFFFFF" stroke="#3A4446" stroke-width="1.8">
          <title>${escapeHtml(comparison.label || 'Đối chiếu')} · ${escapeHtml(p.key)}: ${p.val.toFixed(1)} / ${maxScore}</title>
        </circle>
      `
      )
      .join('');
    comparisonPolygonHtml = `
      <polygon points="${cmpPointsStr}" fill="rgba(58, 68, 70, 0.08)" stroke="#3A4446" stroke-width="2" stroke-dasharray="5 3" stroke-linejoin="round" />
      ${cmpCircles}
    `;
    comparisonLegendHtml = `
      <div class="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 font-label text-label-sm text-light-on-surface-variant mb-1">
        <span class="inline-flex items-center gap-1.5"><span class="w-4 h-0.5 bg-light-primary inline-block"></span>${escapeHtml(primaryLabel)}</span>
        <span class="inline-flex items-center gap-1.5"><span class="w-4 h-0 border-t-2 border-dashed border-light-on-surface-variant inline-block"></span>${escapeHtml(comparison.label || 'Tham chiếu')}</span>
      </div>
    `;
  }

  const nodesAndLabels = dataCoords
    .map(
      (p) => `
      <circle cx="${p.px}" cy="${p.py}" r="4.5" fill="#FFFFFF" stroke="#006872" stroke-width="2.5">
        <title>${escapeHtml(primaryLabel)} · ${escapeHtml(p.key)}: ${p.value.toFixed(1)} / ${maxScore}</title>
      </circle>
      <text x="${p.lx}" y="${p.ly}" text-anchor="${p.anchor}" font-family="Source Sans 3, sans-serif" font-size="12" font-weight="600" fill="#0D1112">
        ${escapeHtml(p.key)} (${p.value.toFixed(1)})
      </text>
    `
    )
    .join('');

  return `
    ${comparisonLegendHtml}
    <svg viewBox="0 0 360 300" role="img" aria-label="Biểu đồ Radar năng lực 4 kỹ năng Reading Listening Speaking Writing" class="w-full max-w-[360px] mx-auto h-auto select-none">
      <title>Biểu đồ mạng nhện 4 kỹ năng: Reading ${reading}, Listening ${listening}, Speaking ${speaking}, Writing ${writing}</title>
      ${ringPolygons}
      ${axisLines}
      ${comparisonPolygonHtml}
      <polygon points="${dataPointsStr}" fill="rgba(0, 104, 114, 0.18)" stroke="#006872" stroke-width="2.5" stroke-linejoin="round" />
      ${nodesAndLabels}
    </svg>
  `;
}

export function renderGroupedBarChartSvg(items, { valueALabel = 'Tiến độ bài học (T07)', valueBLabel = 'Hoàn thành khóa (T04)' } = {}) {
  if (!items || items.length === 0) {
    return `<div class="p-6 text-center font-body text-body-md text-light-on-surface-variant">Chưa có dữ liệu lớp học để vẽ biểu đồ.</div>`;
  }

  const width = 540;
  const height = 250;
  const padLeft = 42;
  const padRight = 16;
  const padTop = 34;
  const padBottom = 46;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const gridLevels = [0, 25, 50, 75, 100];
  const gridHtml = gridLevels
    .map((pct) => {
      const y = (padTop + plotH - (pct / 100) * plotH).toFixed(1);
      return `
        <line x1="${padLeft}" y1="${y}" x2="${width - padRight}" y2="${y}" stroke="${pct === 0 ? '#5A6365' : '#EBF1F2'}" stroke-width="1" ${pct > 0 ? 'stroke-dasharray="3 3"' : ''} />
        <text x="${padLeft - 6}" y="${Number(y) + 3}" text-anchor="end" font-family="Fira Code, monospace" font-size="10" fill="#5A6365">${pct}%</text>
      `;
    })
    .join('');

  const slotW = plotW / items.length;
  const barW = Math.min(24, Math.max(12, Math.floor((slotW - 18) / 2)));

  const barsHtml = items
    .map((item, idx) => {
      const centerX = padLeft + slotW * idx + slotW / 2;
      const valA = Math.max(0, Math.min(100, Number(item.avgLessonPercent) || 0));
      const valB = Math.max(0, Math.min(100, Number(item.completionRatePercent) || 0));
      const hA = (valA / 100) * plotH;
      const hB = (valB / 100) * plotH;
      const xA = (centerX - barW - 2).toFixed(1);
      const xB = (centerX + 2).toFixed(1);
      const yA = (padTop + plotH - hA).toFixed(1);
      const yB = (padTop + plotH - hB).toFixed(1);
      const shortCode = item.classCode.length > 13 ? `${item.classCode.slice(0, 12)}…` : item.classCode;

      return `
        <g>
          <rect x="${xA}" y="${yA}" width="${barW}" height="${Math.max(2, hA).toFixed(1)}" rx="2" fill="#006872">
            <title>${escapeHtml(item.classCode)} · ${escapeHtml(valueALabel)}: ${valA}%</title>
          </rect>
          <text x="${Number(xA) + barW / 2}" y="${Number(yA) - 4}" text-anchor="middle" font-family="Fira Code, monospace" font-size="10" fill="#006872">${valA}%</text>

          <rect x="${xB}" y="${yB}" width="${barW}" height="${Math.max(2, hB).toFixed(1)}" rx="2" fill="#141819">
            <title>${escapeHtml(item.classCode)} · ${escapeHtml(valueBLabel)}: ${valB}%</title>
          </rect>
          <text x="${Number(xB) + barW / 2}" y="${Number(yB) - 4}" text-anchor="middle" font-family="Fira Code, monospace" font-size="10" fill="#141819">${valB}%</text>

          <text x="${centerX.toFixed(1)}" y="${padTop + plotH + 16}" text-anchor="middle" font-family="Fira Code, monospace" font-size="10.5" fill="#0D1112">${escapeHtml(shortCode)}</text>
        </g>
      `;
    })
    .join('');

  return `
    <div class="flex flex-col gap-2">
      <div class="flex flex-wrap items-center gap-4 text-label-sm font-label text-light-on-surface-variant">
        <span class="inline-flex items-center gap-1.5"><span class="w-3 h-3 rounded-sm bg-light-primary inline-block"></span>${escapeHtml(valueALabel)}</span>
        <span class="inline-flex items-center gap-1.5"><span class="w-3 h-3 rounded-sm bg-light-secondary inline-block"></span>${escapeHtml(valueBLabel)}</span>
      </div>
      <svg viewBox="0 0 ${width} ${height}" role="img" aria-label="Biểu đồ cột so sánh tiến độ bài học và tỷ lệ hoàn thành khóa học theo lớp" class="w-full h-auto select-none">
        ${gridHtml}
        ${barsHtml}
      </svg>
    </div>
  `;
}

export function renderHorizontalBarChartSvg(
  rows,
  {
    maxValue = 100,
    unit = '%',
    targetValue = null,
    targetLabel = '',
    lowerIsBetter = false,
    okColor = '#006872',
    alertColor = '#B45309',
  } = {}
) {
  if (!rows || rows.length === 0) {
    return `<div class="p-6 text-center font-body text-body-md text-light-on-surface-variant">Chưa có dữ liệu khớp bộ lọc để dựng đồ thị.</div>`;
  }

  const width = 720;
  const rowHeight = 46;
  const padTop = 26;
  const padBottom = 28;
  const height = padTop + rows.length * rowHeight + padBottom;
  const labelColW = 195;
  const valueColW = 115;
  const barAreaW = width - labelColW - valueColW;
  const safeMax = maxValue > 0 ? maxValue : 100;

  const targetLineHtml =
    targetValue !== null
      ? (() => {
          const tx = (labelColW + Math.min(1, targetValue / safeMax) * barAreaW).toFixed(1);
          return `
            <line x1="${tx}" y1="${padTop - 6}" x2="${tx}" y2="${height - padBottom + 4}" stroke="#3A4446" stroke-width="1.2" stroke-dasharray="4 3" />
            <text x="${tx}" y="14" text-anchor="middle" font-family="Fira Code, monospace" font-size="10.5" fill="#3A4446">${escapeHtml(targetLabel || `${targetValue}${unit}`)}</text>
          `;
        })()
      : '';

  const rowsHtml = rows
    .map((r, i) => {
      const y = padTop + i * rowHeight;
      const val = Math.max(0, Number(r.value) || 0);
      const ratio = Math.min(1, val / safeMax);
      const barW = Math.max(val > 0 ? 6 : 3, Math.round(ratio * barAreaW));

      let fill = okColor;
      if (lowerIsBetter) {
        if (targetValue !== null && val > targetValue) fill = alertColor;
      } else if (val < 75) {
        fill = alertColor;
      }

      return `
        <g>
          <text x="8" y="${y + 16}" font-family="Fira Code, monospace" font-size="11.5" font-weight="600" fill="#006872">${escapeHtml(r.label)}</text>
          <text x="8" y="${y + 32}" font-family="Source Sans 3, sans-serif" font-size="12" fill="#3A4446">${escapeHtml(r.subLabel || '')}</text>

          <rect x="${labelColW}" y="${y + 10}" width="${barAreaW}" height="18" rx="3" fill="#EBF1F2" />
          <rect x="${labelColW}" y="${y + 10}" width="${barW}" height="18" rx="3" fill="${fill}">
            <title>${escapeHtml(r.label)} (${escapeHtml(r.subLabel || '')}): ${val}${unit}${r.detailText ? ` (${escapeHtml(r.detailText)})` : ''}</title>
          </rect>

          <text x="${labelColW + barAreaW + 12}" y="${y + 23}" font-family="Fira Code, monospace" font-size="12" font-weight="600" fill="#0D1112">${val}${escapeHtml(unit)}</text>
          ${r.detailText ? `<text x="${labelColW + barAreaW + 12}" y="${y + 37}" font-family="Source Sans 3, sans-serif" font-size="11" fill="#5A6365">${escapeHtml(r.detailText)}</text>` : ''}
        </g>
      `;
    })
    .join('');

  return `
    <svg viewBox="0 0 ${width} ${height}" role="img" aria-label="Biểu đồ cột ngang so sánh chỉ số giảng dạy theo lớp" class="w-full h-auto select-none">
      ${targetLineHtml}
      ${rowsHtml}
    </svg>
  `;
}

export function renderStackedDistributionSvg(skillStats) {
  if (!skillStats || skillStats.length === 0) {
    return `<div class="p-6 text-center font-body text-body-md text-light-on-surface-variant">Chưa có dữ liệu điểm 4 kỹ năng để dựng biểu đồ phân bố.</div>`;
  }

  const width = 560;
  const rowHeight = 46;
  const padTop = 18;
  const padBottom = 18;
  const labelW = 104;
  const rightMetaW = 72;
  const barAreaW = width - labelW - rightMetaW;
  const barH = 22;
  const height = padTop + skillStats.length * rowHeight + padBottom;

  const segments = [
    { key: 'below5', label: '< 5.0', color: '#BA1A1A', textColor: '#FFFFFF' },
    { key: 'avg5_64', label: '5.0–6.4', color: '#B45309', textColor: '#FFFFFF' },
    { key: 'good65_79', label: '6.5–7.9', color: '#00838F', textColor: '#FFFFFF' },
    { key: 'excellent8', label: '≥ 8.0', color: '#006872', textColor: '#FFFFFF' },
  ];

  const rowsHtml = skillStats
    .map((stat, idx) => {
      const y = padTop + idx * rowHeight;
      const barY = y + 6;
      const total = Number(stat.count) || 0;

      if (total === 0) {
        return `
          <g>
            <text x="8" y="${barY + 15}" font-family="Source Sans 3, sans-serif" font-size="13" font-weight="600" fill="#0D1112">${escapeHtml(stat.shortLabel)}</text>
            <rect x="${labelW}" y="${barY}" width="${barAreaW}" height="${barH}" rx="4" fill="#F3F7F8" stroke="#D0D9DB" stroke-dasharray="4 3" />
            <text x="${labelW + barAreaW / 2}" y="${barY + 15}" text-anchor="middle" font-family="Source Sans 3, sans-serif" font-size="11.5" fill="#5A6365">Chưa có bài chấm</text>
            <text x="${labelW + barAreaW + 10}" y="${barY + 15}" font-family="Fira Code, monospace" font-size="11.5" fill="#5A6365">n=0</text>
          </g>
        `;
      }

      let cursorX = labelW;
      const rects = segments
        .map((seg) => {
          const val = Number(stat.bands?.[seg.key]) || 0;
          if (val <= 0) return '';
          const pct = Math.round((val / total) * 100);
          const segW = (val / total) * barAreaW;
          const x = cursorX;
          cursorX += segW;
          const showInside = segW >= 34;
          return `
            <rect x="${x.toFixed(1)}" y="${barY}" width="${segW.toFixed(1)}" height="${barH}" fill="${seg.color}">
              <title>${escapeHtml(stat.shortLabel)} · Mức ${seg.label}: ${val}/${total} (${pct}%)</title>
            </rect>
            ${showInside ? `<text x="${(x + segW / 2).toFixed(1)}" y="${barY + 15}" text-anchor="middle" font-family="Fira Code, monospace" font-size="10.5" font-weight="600" fill="${seg.textColor}">${pct}%</text>` : ''}
          `;
        })
        .join('');

      return `
        <g>
          <text x="8" y="${barY + 15}" font-family="Source Sans 3, sans-serif" font-size="13" font-weight="600" fill="#0D1112">${escapeHtml(stat.shortLabel)}</text>
          <clipPath id="dist-clip-${idx}">
            <rect x="${labelW}" y="${barY}" width="${barAreaW}" height="${barH}" rx="4" />
          </clipPath>
          <g clip-path="url(#dist-clip-${idx})">${rects}</g>
          <text x="${labelW + barAreaW + 10}" y="${barY + 15}" font-family="Fira Code, monospace" font-size="11.5" fill="#3A4446">n=${total}</text>
        </g>
      `;
    })
    .join('');

  return `
    <div class="flex flex-col gap-2">
      <div class="flex flex-wrap items-center gap-x-4 gap-y-1.5 font-label text-label-sm text-light-on-surface-variant">
        ${segments.map((s) => `<span class="inline-flex items-center gap-1.5"><span class="w-3 h-3 rounded-sm inline-block" style="background:${s.color}"></span>${escapeHtml(s.label)}</span>`).join('')}
      </div>
      <svg viewBox="0 0 ${width} ${height}" role="img" aria-label="Biểu đồ cột chồng phân bố 4 mức điểm cho 4 kỹ năng" class="w-full h-auto select-none">
        ${rowsHtml}
      </svg>
    </div>
  `;
}

/**
 * Biểu đồ Bullet / Range ngang (tham khảo Duolingo English Test & Pearson GSE):
 * Hiển thị dải Min–Max, trung bình, trung vị, vạch chuẩn đầu ra và điểm đối chiếu trên thang 0–10.
 */
export function renderBulletRangeChartSvg(
  skillStats,
  {
    targetScore = null,
    comparison = null,
    primaryLabel = 'Trung bình đang lọc',
    maxScore = 10,
  } = {}
) {
  if (!skillStats || skillStats.length === 0) {
    return `<div class="p-6 text-center font-body text-body-md text-light-on-surface-variant">Chưa có dữ liệu điểm 4 kỹ năng để dựng biểu đồ.</div>`;
  }

  const width = 560;
  const rowHeight = 70;
  const padTop = 34;
  const padBottom = 30;
  const labelW = 86;
  const rightMetaW = 122;
  const barAreaW = width - labelW - rightMetaW;
  const height = padTop + skillStats.length * rowHeight + padBottom;
  const safeMax = maxScore > 0 ? maxScore : 10;
  const hasTarget = targetScore !== null && targetScore !== undefined && Number.isFinite(Number(targetScore));
  const targetVal = hasTarget ? Math.max(0, Math.min(safeMax, Number(targetScore))) : null;
  const scaleX = (v) => labelW + (Math.max(0, Math.min(safeMax, Number(v) || 0)) / safeMax) * barAreaW;

  const gridTicks = [0, 2, 4, 6, 8, 10];
  const gridHtml = gridTicks
    .map((tick) => {
      const x = scaleX(tick).toFixed(1);
      return `
        <line x1="${x}" y1="${padTop - 8}" x2="${x}" y2="${height - padBottom}" stroke="${tick === 0 ? '#5A6365' : '#E2E8F0'}" stroke-width="1" ${tick > 0 ? 'stroke-dasharray="3 3"' : ''} />
        <text x="${x}" y="${height - padBottom + 16}" text-anchor="middle" font-family="Fira Code, monospace" font-size="10.5" fill="#5A6365">${tick}</text>
      `;
    })
    .join('');

  const targetLineHtml = hasTarget
    ? (() => {
        const tx = scaleX(targetVal).toFixed(1);
        return `
          <line x1="${tx}" y1="${padTop - 12}" x2="${tx}" y2="${height - padBottom + 2}" stroke="#0F766E" stroke-width="1.8" stroke-dasharray="5 3" />
          <text x="${tx}" y="14" text-anchor="middle" font-family="Fira Code, monospace" font-size="10.5" font-weight="600" fill="#0F766E">Chuẩn ${targetVal.toFixed(1)}</text>
        `;
      })()
    : '';

  const rowsHtml = skillStats
    .map((stat, idx) => {
      const y = padTop + idx * rowHeight;
      const barY = y + 22;
      const barH = 20;
      const centerY = barY + barH / 2;

      if (!stat.hasData) {
        return `
          <g>
            <text x="4" y="${centerY + 4}" font-family="Source Sans 3, sans-serif" font-size="13" font-weight="600" fill="#0D1112">${escapeHtml(stat.shortLabel)}</text>
            <rect x="${labelW}" y="${barY}" width="${barAreaW}" height="${barH}" rx="4" fill="#F8FAFC" stroke="#CBD5E1" stroke-dasharray="4 3" />
            <text x="${labelW + barAreaW / 2}" y="${centerY + 4}" text-anchor="middle" font-family="Source Sans 3, sans-serif" font-size="11.5" fill="#5A6365">Chưa có bài chấm</text>
            <text x="${labelW + barAreaW + 14}" y="${centerY + 4}" font-family="Fira Code, monospace" font-size="11.5" fill="#5A6365">— · n=0</text>
          </g>
        `;
      }

      const minVal = Number(stat.min);
      const maxVal = Number(stat.max);
      const avgVal = Number(stat.avg);
      const medVal = Number(stat.median);
      const minX = scaleX(minVal);
      const maxX = scaleX(maxVal);
      const avgX = scaleX(avgVal);
      const medX = scaleX(medVal);
      const belowTarget = hasTarget && avgVal < targetVal;
      const barColor = belowTarget ? '#D97706' : '#006872';

      const rangeW = Math.max(4, maxX - minX);
      const cmpValRaw = comparison ? comparison[stat.key] : null;
      const hasCmp = cmpValRaw !== null && cmpValRaw !== undefined && Number.isFinite(Number(cmpValRaw)) && Number(cmpValRaw) > 0;
      const cmpVal = hasCmp ? Number(cmpValRaw) : null;
      const cmpX = hasCmp ? scaleX(cmpVal) : null;
      const cmpMarkerHtml = hasCmp
        ? `<polygon points="${cmpX.toFixed(1)},${(centerY - 6).toFixed(1)} ${(cmpX + 6).toFixed(1)},${centerY.toFixed(1)} ${cmpX.toFixed(1)},${(centerY + 6).toFixed(1)} ${(cmpX - 6).toFixed(1)},${centerY.toFixed(1)}" fill="#FFFFFF" stroke="#3A4446" stroke-width="1.8">
             <title>${escapeHtml(comparison.label || 'Đối chiếu')} · ${escapeHtml(stat.shortLabel)}: ${cmpVal.toFixed(1)} / ${safeMax}</title>
           </polygon>`
        : '';

      const delta = hasTarget ? Number((avgVal - targetVal).toFixed(1)) : null;
      const deltaText = delta === null ? '' : `${delta >= 0 ? '+' : ''}${delta.toFixed(1)}`;
      const deltaColor = delta === null ? '#5A6365' : delta >= 0 ? '#0F766E' : '#BA1A1A';

      const isSinglePoint = Math.abs(maxX - minX) < 34;
      const rangeLabelsHtml = isSinglePoint
        ? `<text x="${((minX + maxX) / 2).toFixed(1)}" y="${barY + barH + 14}" text-anchor="middle" font-family="Fira Code, monospace" font-size="10" font-weight="600" fill="#1D4ED8">${minVal === maxVal ? minVal.toFixed(1) : `${minVal.toFixed(1)}–${maxVal.toFixed(1)}`}</text>`
        : `<text x="${minX.toFixed(1)}" y="${barY + barH + 14}" text-anchor="middle" font-family="Fira Code, monospace" font-size="10" font-weight="600" fill="#1D4ED8">${minVal.toFixed(1)}</text>
           <text x="${maxX.toFixed(1)}" y="${barY + barH + 14}" text-anchor="middle" font-family="Fira Code, monospace" font-size="10" font-weight="600" fill="#1D4ED8">${maxVal.toFixed(1)}</text>`;

      const medLabelAnchor = medX < labelW + 30 ? 'start' : medX > labelW + barAreaW - 30 ? 'end' : 'middle';

      return `
        <g>
          <text x="4" y="${centerY + 4}" font-family="Source Sans 3, sans-serif" font-size="13" font-weight="600" fill="#0D1112">${escapeHtml(stat.shortLabel)}</text>
          <rect x="${labelW}" y="${barY}" width="${barAreaW}" height="${barH}" rx="4" fill="#F1F5F9" />
          <rect x="${minX.toFixed(1)}" y="${barY}" width="${rangeW.toFixed(1)}" height="${barH}" rx="4" fill="#DBEAFE" stroke="#2563EB" stroke-width="1">
            <title>${escapeHtml(stat.shortLabel)} · Dải Min–Max: ${minVal.toFixed(1)}–${maxVal.toFixed(1)}</title>
          </rect>
          <line x1="${minX.toFixed(1)}" y1="${barY}" x2="${minX.toFixed(1)}" y2="${barY + barH}" stroke="#2563EB" stroke-width="2" />
          <line x1="${maxX.toFixed(1)}" y1="${barY}" x2="${maxX.toFixed(1)}" y2="${barY + barH}" stroke="#2563EB" stroke-width="2" />
          <rect x="${labelW}" y="${barY + 6}" width="${Math.max(3, avgX - labelW).toFixed(1)}" height="8" rx="2" fill="${barColor}">
            <title>${escapeHtml(primaryLabel)} · ${escapeHtml(stat.shortLabel)}: TB ${avgVal.toFixed(1)} / ${safeMax} (Trung vị ${medVal.toFixed(1)}, n=${stat.count})</title>
          </rect>
          <circle cx="${avgX.toFixed(1)}" cy="${centerY.toFixed(1)}" r="4.5" fill="${barColor}" stroke="#FFFFFF" stroke-width="1.6">
            <title>${escapeHtml(primaryLabel)} · ${escapeHtml(stat.shortLabel)}: TB ${avgVal.toFixed(1)}</title>
          </circle>
          <line x1="${medX.toFixed(1)}" y1="${barY - 5}" x2="${medX.toFixed(1)}" y2="${barY + barH + 3}" stroke="#7C3AED" stroke-width="2.6">
            <title>${escapeHtml(stat.shortLabel)} · Trung vị: ${medVal.toFixed(1)}</title>
          </line>
          <circle cx="${medX.toFixed(1)}" cy="${(barY - 5).toFixed(1)}" r="2.8" fill="#7C3AED" />
          <text x="${medX.toFixed(1)}" y="${barY - 10}" text-anchor="${medLabelAnchor}" font-family="Fira Code, monospace" font-size="10" font-weight="600" fill="#6D28D9">TV ${medVal.toFixed(1)}</text>
          ${rangeLabelsHtml}
          ${cmpMarkerHtml}
          <text x="${labelW + barAreaW + 14}" y="${centerY - 1}" font-family="Fira Code, monospace" font-size="12" font-weight="600" fill="#0D1112">${avgVal.toFixed(1)}${deltaText ? ` <tspan font-size="10.5" fill="${deltaColor}">(${escapeHtml(deltaText)})</tspan>` : ''}</text>
          <text x="${labelW + barAreaW + 14}" y="${centerY + 14}" font-family="Source Sans 3, sans-serif" font-size="11" fill="#5A6365">n=${stat.count} · Đạt ${stat.passRatePercent}%</text>
        </g>
      `;
    })
    .join('');

  return `
    <div class="flex flex-col gap-2">
      <div class="flex flex-wrap items-center gap-x-4 gap-y-1.5 font-label text-label-sm text-light-on-surface-variant">
        <span class="inline-flex items-center gap-1.5"><span class="w-3 h-2 rounded-sm inline-block" style="background:#006872"></span>TB (${escapeHtml(primaryLabel)})</span>
        <span class="inline-flex items-center gap-1.5"><span class="w-3 h-2 rounded-sm inline-block" style="background:#D97706"></span>TB dưới chuẩn</span>
        <span class="inline-flex items-center gap-1.5"><span class="w-3.5 h-2.5 rounded-sm inline-block" style="background:#DBEAFE;border:1px solid #2563EB"></span>Dải Min–Max</span>
        <span class="inline-flex items-center gap-1.5"><span class="w-1 h-3.5 rounded-sm inline-block" style="background:#7C3AED"></span>Trung vị (TV)</span>
        ${hasTarget ? `<span class="inline-flex items-center gap-1.5"><span class="w-3.5 h-0 inline-block" style="border-top:2px dashed #0F766E"></span>Chuẩn ${targetVal.toFixed(1)}</span>` : ''}
        ${comparison ? `<span class="inline-flex items-center gap-1.5"><span class="w-2.5 h-2.5 inline-block border border-light-on-surface-variant bg-light-surface-container-lowest" style="transform:rotate(45deg)"></span>${escapeHtml(comparison.label || 'Đối chiếu')}</span>` : ''}
      </div>
      <svg viewBox="0 0 ${width} ${height}" role="img" aria-label="Biểu đồ thanh ngang kèm dải Min-Max, trung vị và chuẩn đầu ra 4 kỹ năng" class="w-full h-auto select-none">
        ${gridHtml}
        ${targetLineHtml}
        ${rowsHtml}
      </svg>
    </div>
  `;
}
