// An unrelated component that happens to be called Button.
export function Button(props: { variant: string }) {
  return <a>{props.variant}</a>;
}
