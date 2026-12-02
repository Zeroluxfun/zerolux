// The letters and numbers of a text, in order: lower case, links reduced to their words, a point kept only between
// two digits. Two copies of a report that differ only in capitals, spacing, punctuation or markup come out the same;
// change a word or a figure and they do not. The server has the same function (src/proofs.js).
export function canon(text) {
  return String(text ?? '').normalize('NFKC').toLowerCase()
    .replace(/!?\[([^\]\n]*)\]\((?:[^()\s]|\([^()\s]*\))*\)/g, '$1')
    .replace(/(\d)[.,](?=\d)/g, '$1\u0001')
    .replace(/[^\p{L}\p{N}\u0001]+/gu, '')
    .replace(/\u0001/g, '.');
}
export const sha256 = async (text) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))].map((b) => b.toString(16).padStart(2, '0')).join('');
