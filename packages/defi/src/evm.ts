/** viem wants the `0x${string}` template type; shared schemas type addresses as plain strings. */
export type Address = `0x${string}`;
export const asAddress = (a: string): Address => a as Address;
