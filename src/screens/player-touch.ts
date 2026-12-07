// Touch controls of the players on a phone (multi-device Android P2, owner's choice "touch layer"):
// the live and movie / episode players stay as they are and offer this small interface; the phone
// layout lays its own controls over the picture (screens/phone/phone-player-controls.ts) and calls
// it. Types only: the Samsung bundle gets no factory, so nothing here runs there.
import type { RemoteKey } from '../navigation/keys.ts';

export interface TouchPlayerState {
  phase: string;
  positionMs: number;
  durationMs: number;
  seekable: boolean;
}

export interface TouchPlayerApi {
  /** Live TV (channels) rather than a movie or episode (a timeline). */
  live: boolean;
  /** Title on top: the channel or the movie / episode. */
  title(): string;
  /** Second line: the programme on now (live); '' when none. */
  sub(): string;
  state(): TouchPlayerState;
  onChange(fn: () => void): () => void;
  /** A remote key through the player's own handling: the same code paths as the remote. */
  key(k: RemoteKey): void;
  /** Back, as the remote's Back (a list or sheet closes first, else the player closes). */
  back(): void;
  /** Movies / episodes: seek relative or to a position (a notice when the stream can't seek). */
  seekBy?: (ms: number) => void;
  seekTo?: (ms: number) => void;
  /** Movies / episodes: the audio and subtitle sheet. */
  tracks?: () => void;
  /** Episodes: back to the series page; null for a movie. */
  episodes?: (() => void) | null;
  /** A sheet, list or prompt of the player is open: the touch controls step aside. */
  busy(): boolean;
  /** A sheet or list is open that a tap beside it closes (as Back); false for the next-episode prompt. */
  tapCloses(): boolean;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(h: unknown): void;
}

export interface TouchControls {
  readonly element: HTMLElement;
  /** Show the controls (and hide them again after a while during playback). */
  show(): void;
  destroy(): void;
}

/** Given to the players; returns null outside the phone layout (the TV controls stay). */
export type TouchControlsFactory = (api: TouchPlayerApi) => TouchControls | null;
