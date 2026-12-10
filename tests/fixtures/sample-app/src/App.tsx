import { Button, Card } from './components';

export function App({ go }: { go: () => void }) {
  return (
    <main>
      <Card title="Welcome" />
      <Button variant="primary" size="lg">
        Save
      </Button>
      <Button variant="ghost" disabled onClick={() => go()} />
    </main>
  );
}
