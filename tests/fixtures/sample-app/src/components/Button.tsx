import type { ReactNode } from 'react';

export interface ButtonProps {
  variant?: 'primary' | 'ghost' | 'danger';
  size?: 'sm' | 'lg';
  disabled?: boolean;
  onClick?: () => void;
  children?: ReactNode;
}

export function Button({ variant = 'primary', children }: ButtonProps) {
  return <button className={variant}>{children}</button>;
}

// A usage inside the defining file itself.
export function ButtonRow() {
  return <Button size="sm">Row</Button>;
}
