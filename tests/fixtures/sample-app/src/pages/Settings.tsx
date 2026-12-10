import { Button as Btn } from '@/components/Button';

export function Settings(rest: Record<string, unknown>) {
  // Shadowing: this local Button is NOT the imported one.
  const Button = () => null;
  return (
    <>
      <Btn variant="primary" {...rest} />
      <Button />
    </>
  );
}
