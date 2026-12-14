import {
  matchesKey,
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
} from '@earendil-works/pi-tui';
import goals from './goals.mjs';

export default function extension(pi) {
  goals(pi, { matchesKey, truncateToWidth, visibleWidth, wrapTextWithAnsi });
}
