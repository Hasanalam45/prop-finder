// TypeScript ESM style: ".js" specifier pointing at a .tsx file.
import { Button } from '../components/Button.js';

export const Esm = ({ count }: { count: number }) => (
  <Button variant={`ghost`} size={count > 3 ? 'lg' : 'sm'}></Button>
);
