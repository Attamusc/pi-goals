import { truncateToWidth, wrapTextWithAnsi } from '@earendil-works/pi-tui';
import goals from './goals.mjs';

export default function extension(pi) {
  goals(pi, { truncateToWidth, wrapTextWithAnsi });
}
