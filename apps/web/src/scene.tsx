import { Application, extend, useTick } from "@pixi/react";
import { Container, Graphics, Text, type Graphics as GraphicsType } from "pixi.js";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { CharacterProfile, Position, WorldConfig } from "@cog/contracts";

extend({ Container, Graphics, Text });

const TILE = 50;
const CHARACTER_COLORS: Record<string, number> = {
  chr_xiaoqing: 0xc36b7f,
  chr_azhe: 0x4e7fa6,
  chr_wenwen: 0x6f9b73,
};

interface SceneProps {
  readonly worldConfig: WorldConfig;
  readonly profiles: readonly CharacterProfile[];
  readonly positions: Readonly<Record<string, Position>>;
  readonly paused: boolean;
  readonly utterance?: { readonly actorId: string; readonly text: string };
}

function Room({ bounds, label }: {
  readonly bounds: { readonly x: number; readonly y: number; readonly w: number; readonly h: number };
  readonly label: string;
}): React.JSX.Element {
  const draw = useCallback((graphics: GraphicsType) => {
    graphics.clear();
    graphics.setFillStyle({ color: 0xf4efe5 });
    graphics.rect(bounds.x * TILE + 2, bounds.y * TILE + 2, bounds.w * TILE - 4, bounds.h * TILE - 4);
    graphics.fill();
    graphics.setStrokeStyle({ color: 0x8e826f, width: 2 });
    graphics.rect(bounds.x * TILE + 2, bounds.y * TILE + 2, bounds.w * TILE - 4, bounds.h * TILE - 4);
    graphics.stroke();
  }, [bounds]);
  return (
    <pixiContainer>
      <pixiGraphics draw={draw} />
      <pixiText
        text={label}
        x={bounds.x * TILE + 8}
        y={bounds.y * TILE + 6}
        style={{ fill: 0x4a4339, fontFamily: "sans-serif", fontSize: 13 }}
      />
    </pixiContainer>
  );
}

function ObjectMarker({ position, label }: {
  readonly position: Position;
  readonly label: string;
}): React.JSX.Element {
  const draw = useCallback((graphics: GraphicsType) => {
    graphics.clear();
    graphics.setFillStyle({ color: 0x7b6d5c });
    graphics.roundRect(position.x * TILE + 10, position.y * TILE + 10, 30, 30, 4);
    graphics.fill();
  }, [position]);
  return (
    <pixiContainer>
      <pixiGraphics draw={draw} />
      <pixiText
        text={label}
        x={position.x * TILE + 25}
        y={position.y * TILE + 43}
        anchor={0.5}
        style={{ fill: 0x2d2923, fontFamily: "sans-serif", fontSize: 11 }}
      />
    </pixiContainer>
  );
}

function AnimatedCharacter({ id, name, position, paused }: {
  readonly id: string;
  readonly name: string;
  readonly position: Position;
  readonly paused: boolean;
}): React.JSX.Element {
  const [rendered, setRendered] = useState(position);
  const target = useRef(position);
  useEffect(() => {
    target.current = position;
    if (paused) setRendered(position);
  }, [paused, position]);
  const animate = useCallback(() => {
    setRendered((current) => {
      const x = current.x + (target.current.x - current.x) * 0.18;
      const y = current.y + (target.current.y - current.y) * 0.18;
      if (Math.abs(x - target.current.x) < 0.01 && Math.abs(y - target.current.y) < 0.01) {
        return target.current;
      }
      return { x, y };
    });
  }, []);
  useTick({ callback: animate, isEnabled: !paused });
  const draw = useCallback((graphics: GraphicsType) => {
    graphics.clear();
    graphics.setFillStyle({ color: CHARACTER_COLORS[id] ?? 0x555555 });
    graphics.circle(0, 0, 15);
    graphics.fill();
    graphics.setStrokeStyle({ color: 0xffffff, width: 2 });
    graphics.circle(0, 0, 15);
    graphics.stroke();
  }, [id]);
  return (
    <pixiContainer x={rendered.x * TILE + 25} y={rendered.y * TILE + 25}>
      <pixiGraphics draw={draw} />
      <pixiText
        text={name}
        y={21}
        anchor={{ x: 0.5, y: 0 }}
        style={{ fill: 0x1f1d19, fontFamily: "sans-serif", fontSize: 12, fontWeight: "600" }}
      />
    </pixiContainer>
  );
}

function SceneSpeech({ position, text }: {
  readonly position: Position;
  readonly text: string;
}): React.JSX.Element {
  const width = 190;
  const height = 48;
  const draw = useCallback((graphics: GraphicsType) => {
    graphics.clear();
    graphics.setFillStyle({ color: 0xfffdf8 });
    graphics.roundRect(-width / 2, -height, width, height, 5);
    graphics.fill();
    graphics.setStrokeStyle({ color: 0x386c62, width: 2 });
    graphics.roundRect(-width / 2, -height, width, height, 5);
    graphics.stroke();
  }, []);
  return (
    <pixiContainer x={position.x * TILE + 25} y={position.y * TILE - 4}>
      <pixiGraphics draw={draw} />
      <pixiText
        text={text}
        x={-width / 2 + 8}
        y={-height + 7}
        style={{ fill: 0x27231d, fontFamily: "sans-serif", fontSize: 12, wordWrap: true, wordWrapWidth: width - 16 }}
      />
    </pixiContainer>
  );
}

export function ApartmentScene({ worldConfig, profiles, positions, paused, utterance }: SceneProps): React.JSX.Element {
  const profileMap = useMemo(
    () => new Map(profiles.map((profile) => [profile.character_id, profile])),
    [profiles],
  );
  const speechPosition = utterance === undefined ? undefined : positions[utterance.actorId];
  return (
    <div className="scene-canvas" aria-label="公寓俯視場景">
      <Application
        width={worldConfig.scene.grid.width * TILE}
        height={worldConfig.scene.grid.height * TILE}
        background={0xd8d1c4}
        antialias
      >
        {worldConfig.scene.locations.map((location) => (
          <Room key={location.location_id} bounds={location.bounds} label={location.name} />
        ))}
        {worldConfig.scene.objects.map((object) => (
          <ObjectMarker key={object.object_id} position={object.tile} label={object.name} />
        ))}
        {Object.entries(positions).map(([id, position]) => (
          <AnimatedCharacter
            key={id}
            id={id}
            name={profileMap.get(id)?.name ?? id}
            position={position}
            paused={paused}
          />
        ))}
        {utterance !== undefined && speechPosition !== undefined && (
          <SceneSpeech position={speechPosition} text={utterance.text} />
        )}
      </Application>
    </div>
  );
}
