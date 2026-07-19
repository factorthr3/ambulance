// Real map for web using Leaflet + OpenStreetMap tiles (no API key required).
//
// Metro picks this `.web.js` file on web and the native `MapView.js` (stylised
// grid) on iOS/Android. Same props on both:
//   bounds, markers [{ id, lat, lng, kind, label, animate }], route {from,to},
//   height, style, onPress(latlng)
//
// Leaflet is loaded once from a CDN at runtime so we don't need a bundler CSS
// pipeline or an extra npm dependency.

import React, { useEffect, useRef } from 'react';
import { UK_CENTER } from '../config';

const LEAFLET_CSS = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css';
const LEAFLET_JS = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js';

let leafletPromise = null;
function loadLeaflet() {
  if (typeof window !== 'undefined' && window.L) return Promise.resolve(window.L);
  if (leafletPromise) return leafletPromise;
  leafletPromise = new Promise((resolve, reject) => {
    if (!document.querySelector(`link[href="${LEAFLET_CSS}"]`)) {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = LEAFLET_CSS;
      document.head.appendChild(link);
    }
    const existing = document.querySelector(`script[src="${LEAFLET_JS}"]`);
    if (existing) {
      existing.addEventListener('load', () => resolve(window.L));
      return;
    }
    const script = document.createElement('script');
    script.src = LEAFLET_JS;
    script.onload = () => resolve(window.L);
    script.onerror = reject;
    document.head.appendChild(script);
  });
  return leafletPromise;
}

const KIND_GLYPH = { ambulance: '🚑', pickup: '📍', hospital: '🏥' };

function iconHtml(kind, label) {
  const glyph = KIND_GLYPH[kind] || '📍';
  const tag = label
    ? `<div style="background:rgba(15,23,32,.9);border:1px solid #31465e;border-radius:6px;color:#f2f6fb;font:700 10px sans-serif;padding:1px 5px;margin-top:2px;white-space:nowrap;">${label}</div>`
    : '';
  return `<div style="display:flex;flex-direction:column;align-items:center;transform:translateY(-40%);">
    <div style="font-size:26px;line-height:1;">${glyph}</div>${tag}</div>`;
}

export default function MapView({ markers = [], route = null, height = 320, style, onPress }) {
  const containerRef = useRef(null);
  const mapRef = useRef(null);
  const layerRef = useRef(null);
  const onPressRef = useRef(onPress);
  const fitKeyRef = useRef('');
  // Keep the latest props available to async init without re-binding.
  const propsRef = useRef({ markers, route });
  onPressRef.current = onPress;
  propsRef.current = { markers, route };

  // Idempotent: create the Leaflet map once the CDN script + container are ready.
  function ensureMap() {
    const L = window.L;
    if (!L || !containerRef.current || mapRef.current) return mapRef.current;
    const map = L.map(containerRef.current, { zoomControl: true, attributionControl: true });
    map.setView([UK_CENTER.lat, UK_CENTER.lng], 6);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '© OpenStreetMap contributors',
    }).addTo(map);
    map.on('click', (e) => onPressRef.current?.({ lat: e.latlng.lat, lng: e.latlng.lng }));
    layerRef.current = L.layerGroup().addTo(map);
    mapRef.current = map;
    // The container is often sized slightly after mount; nudge Leaflet to remeasure.
    setTimeout(() => mapRef.current && mapRef.current.invalidateSize(), 0);
    return map;
  }

  function draw() {
    const L = window.L;
    if (!L) return;
    const map = ensureMap();
    const layer = layerRef.current;
    if (!map || !layer) return;

    const { markers: ms, route: rt } = propsRef.current;
    layer.clearLayers();

    ms.forEach((m) => {
      L.marker([m.lat, m.lng], {
        icon: L.divIcon({ className: 'dispatcher-marker', html: iconHtml(m.kind, m.label), iconSize: [0, 0] }),
        zIndexOffset: m.kind === 'ambulance' ? 1000 : 0,
      }).addTo(layer);
    });

    if (rt?.from && rt?.to) {
      L.polyline(
        [[rt.from.lat, rt.from.lng], [rt.to.lat, rt.to.lng]],
        { color: '#2f7bf6', weight: 3, dashArray: '6 8' }
      ).addTo(layer);
    }

    // Only refit when the *static* markers change (pickup/hospital), not on every
    // ambulance tick — otherwise the map jitters.
    const staticPts = ms.filter((m) => !m.animate).map((m) => `${m.lat.toFixed(4)},${m.lng.toFixed(4)}`);
    const fitKey = staticPts.join('|');
    if (fitKey && fitKey !== fitKeyRef.current) {
      fitKeyRef.current = fitKey;
      const pts = ms.map((m) => [m.lat, m.lng]);
      if (pts.length === 1) map.setView(pts[0], 14);
      else if (pts.length > 1) map.fitBounds(pts, { padding: [50, 50], maxZoom: 15 });
      setTimeout(() => mapRef.current && mapRef.current.invalidateSize(), 0);
    }
  }

  // Load Leaflet, then draw. Runs once.
  useEffect(() => {
    let cancelled = false;
    loadLeaflet().then(() => {
      if (!cancelled) draw();
    });
    return () => {
      cancelled = true;
      if (mapRef.current) {
        mapRef.current.remove();
        mapRef.current = null;
        layerRef.current = null;
        fitKeyRef.current = '';
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Redraw whenever markers/route change (also lazily inits the map if needed).
  useEffect(() => {
    draw();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [markers, route]);

  return (
    <div
      ref={containerRef}
      style={{
        height,
        width: '100%',
        borderRadius: 14,
        overflow: 'hidden',
        border: '1px solid #31465e',
        ...(style && typeof style === 'object' ? style : {}),
      }}
    />
  );
}
