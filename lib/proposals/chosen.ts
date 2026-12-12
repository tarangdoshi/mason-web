/* The customer's option choice on /p/[token] (founder, field test 13 Dec). Choosing only tells Mason; staff
   confirm the Accept. */

/** The confirmation after a choice. Placeholder wording until the CMO approves it. */
export function chosenMessage(label: string, price: string): string {
  return `You've chosen the ${label}, ${price}. Mason will call you to confirm the details and the installation date.`;
}

/** Where this device remembers the choice for one link (localStorage). */
export const chosenKey = (token: string) => `mason-proposal-chosen:${token}`;
