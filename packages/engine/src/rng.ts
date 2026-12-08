function splitMix32(value: number): number {
  let next = (value + 0x9e3779b9) >>> 0;
  next = Math.imul(next ^ (next >>> 16), 0x21f0aaad);
  next = Math.imul(next ^ (next >>> 15), 0x735a2d97);
  return (next ^ (next >>> 15)) >>> 0;
}

function rotateLeft(value: number, count: number): number {
  return ((value << count) | (value >>> (32 - count))) >>> 0;
}

function seedWord(seed: string): number {
  let value = 0x811c9dc5;
  for (let index = 0; index < seed.length; index += 1) {
    value ^= seed.charCodeAt(index);
    value = Math.imul(value, 0x01000193) >>> 0;
  }
  return value;
}

export class SeededRng {
  readonly words: readonly [number, number, number, number];

  constructor(seedOrWords: string | readonly [number, number, number, number]) {
    let words: readonly [number, number, number, number];
    if (typeof seedOrWords === "string") {
      if (/^[0-9a-f]{32}$/iu.test(seedOrWords)) {
        words = [0, 1, 2, 3].map((index) =>
          Number.parseInt(seedOrWords.slice(index * 8, index * 8 + 8), 16) >>> 0,
        ) as unknown as readonly [number, number, number, number];
      } else {
        const first = seedWord(seedOrWords);
        words = [splitMix32(first), splitMix32(first + 1), splitMix32(first + 2), splitMix32(first + 3)];
      }
    } else words = [...seedOrWords];
    this.words = words.every((word) => word === 0) ? [1, 0, 0, 0] : words;
  }

  nextUint32(): { readonly value: number; readonly rng: SeededRng } {
    const [s0, s1, s2, s3] = this.words;
    const value = Math.imul(rotateLeft(Math.imul(s1, 5) >>> 0, 7), 9) >>> 0;
    const temporary = (s1 << 9) >>> 0;
    let n2 = (s2 ^ s0) >>> 0;
    let n3 = (s3 ^ s1) >>> 0;
    const n1 = (s1 ^ n2) >>> 0;
    const n0 = (s0 ^ n3) >>> 0;
    n2 = (n2 ^ temporary) >>> 0;
    n3 = rotateLeft(n3, 11);
    return { value, rng: new SeededRng([n0, n1, n2, n3]) };
  }

  nextFloat(): { readonly value: number; readonly rng: SeededRng } {
    const next = this.nextUint32();
    return { value: next.value / 0x1_0000_0000, rng: next.rng };
  }

  integer(minimum: number, maximum: number): { readonly value: number; readonly rng: SeededRng } {
    if (!Number.isInteger(minimum) || !Number.isInteger(maximum) || maximum < minimum) {
      throw new Error("Invalid integer range.");
    }
    const next = this.nextUint32();
    return { value: minimum + (next.value % (maximum - minimum + 1)), rng: next.rng };
  }

  serialize(): string {
    return this.words.map((word) => word.toString(16).padStart(8, "0")).join("");
  }
}
