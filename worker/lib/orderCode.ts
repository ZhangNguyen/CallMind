// Spec alphabet (no 0/O/1/I). Length 32 divides 256, so `byte % 32` is unbiased.
const ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";

export const newOrderCode = () => "CM-" + Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => ALPHABET[b % 32]).join("");
