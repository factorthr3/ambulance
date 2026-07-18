// Custom lightweight map for the demo.
//
// No native maps and no API key: we draw a stylised street grid as a static
// background and project { lat, lng } points onto screen coordinates within the
// given bounds. The ambulance marker glides between position updates via the
// Animated API, so the 2s server ticks look like continuous movement.

import React, { useEffect, useRef, useState } from 'react';
import { View, Text, Animated, StyleSheet, Easing, Pressable } from 'react-native';
import { colors, radius } from '../theme';

// Project a { lat, lng } to { x, y } pixel coordinates for a given size + bounds.
function project(point, bounds, size) {
  const { minLat, maxLat, minLng, maxLng } = bounds;
  const x = ((point.lng - minLng) / (maxLng - minLng)) * size.width;
  // Invert latitude so north is up.
  const y = ((maxLat - point.lat) / (maxLat - minLat)) * size.height;
  return { x, y };
}

// Inverse of project(): screen { x, y } back to { lat, lng } within bounds.
function unproject(x, y, bounds, size) {
  const { minLat, maxLat, minLng, maxLng } = bounds;
  const lng = minLng + (x / size.width) * (maxLng - minLng);
  const lat = maxLat - (y / size.height) * (maxLat - minLat);
  return { lat, lng };
}

const KIND_STYLE = {
  ambulance: { color: colors.primary, glyph: '🚑', size: 34 },
  pickup: { color: colors.warning, glyph: '📍', size: 30 },
  hospital: { color: colors.success, glyph: '🏥', size: 30 },
};

function StaticMarker({ pos, kind, label }) {
  const s = KIND_STYLE[kind] || KIND_STYLE.pickup;
  return (
    <View
      pointerEvents="none"
      style={[styles.marker, { left: pos.x - s.size / 2, top: pos.y - s.size }]}
    >
      <Text style={{ fontSize: s.size }}>{s.glyph}</Text>
      {label ? (
        <View style={[styles.label, { borderColor: s.color }]}>
          <Text style={styles.labelText}>{label}</Text>
        </View>
      ) : null}
    </View>
  );
}

function AnimatedAmbulance({ target, label }) {
  const anim = useRef(new Animated.ValueXY(target)).current;
  const s = KIND_STYLE.ambulance;

  useEffect(() => {
    // Glide toward the newest position over roughly one server tick.
    Animated.timing(anim, {
      toValue: target,
      duration: 1900,
      easing: Easing.linear,
      useNativeDriver: false,
    }).start();
  }, [target.x, target.y]);

  return (
    <Animated.View
      pointerEvents="none"
      style={[
        styles.marker,
        {
          transform: [
            { translateX: Animated.subtract(anim.x, s.size / 2) },
            { translateY: Animated.subtract(anim.y, s.size) },
          ],
        },
      ]}
    >
      <Text style={{ fontSize: s.size }}>{s.glyph}</Text>
      {label ? (
        <View style={[styles.label, { borderColor: s.color }]}>
          <Text style={styles.labelText}>{label}</Text>
        </View>
      ) : null}
    </Animated.View>
  );
}

// Draw a dashed connector between two projected points.
function RouteLine({ from, to }) {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const length = Math.hypot(dx, dy);
  const angle = (Math.atan2(dy, dx) * 180) / Math.PI;
  return (
    <View
      pointerEvents="none"
      style={{
        position: 'absolute',
        left: from.x,
        top: from.y,
        width: length,
        height: 0,
        borderTopWidth: 3,
        borderColor: colors.primary,
        borderStyle: 'dashed',
        transform: [{ translateY: -1.5 }, { rotateZ: `${angle}deg` }],
        transformOrigin: 'left center',
      }}
    />
  );
}

// A faint grid to suggest city blocks.
function StreetGrid({ size }) {
  const cols = 6;
  const rows = 8;
  const lines = [];
  for (let i = 1; i < cols; i++) {
    lines.push(
      <View
        key={`v${i}`}
        style={[styles.gridLine, { left: (size.width / cols) * i, top: 0, bottom: 0, width: 1 }]}
      />
    );
  }
  for (let j = 1; j < rows; j++) {
    lines.push(
      <View
        key={`h${j}`}
        style={[styles.gridLine, { top: (size.height / rows) * j, left: 0, right: 0, height: 1 }]}
      />
    );
  }
  return <>{lines}</>;
}

export default function MapView({
  bounds,
  markers = [],
  route = null,
  height = 320,
  style,
  onPress, // (latlng) => void — tap to place a pin
}) {
  const [size, setSize] = useState({ width: 0, height });

  const ready = size.width > 0 && size.height > 0;

  function handlePress(e) {
    if (!onPress || !ready) return;
    const { locationX, locationY } = e.nativeEvent;
    onPress(unproject(locationX, locationY, bounds, size));
  }

  return (
    <Pressable
      style={[styles.map, { height }, style]}
      onPress={onPress ? handlePress : undefined}
      onLayout={(e) =>
        setSize({ width: e.nativeEvent.layout.width, height: e.nativeEvent.layout.height })
      }
    >
      <StreetGrid size={size} />

      {ready && route ? (
        <RouteLine
          from={project(route.from, bounds, size)}
          to={project(route.to, bounds, size)}
        />
      ) : null}

      {ready &&
        markers.map((m) => {
          const pos = project(m, bounds, size);
          if (m.animate) {
            return <AnimatedAmbulance key={m.id} target={pos} label={m.label} />;
          }
          return <StaticMarker key={m.id} pos={pos} kind={m.kind} label={m.label} />;
        })}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  map: {
    width: '100%',
    borderRadius: radius.md,
    backgroundColor: '#12202b',
    borderWidth: 1,
    borderColor: colors.border,
    overflow: 'hidden',
  },
  gridLine: { position: 'absolute', backgroundColor: 'rgba(120,160,200,0.10)' },
  marker: { position: 'absolute', alignItems: 'center' },
  label: {
    backgroundColor: 'rgba(15,23,32,0.9)',
    borderWidth: 1,
    borderRadius: radius.sm,
    paddingHorizontal: 6,
    paddingVertical: 2,
    marginTop: 2,
  },
  labelText: { color: colors.text, fontSize: 10, fontWeight: '700' },
});
