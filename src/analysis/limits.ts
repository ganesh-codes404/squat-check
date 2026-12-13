// What the app accepts (shown in the interface and enforced by the pipeline and the link fetcher).
export const LIMITS = {
  maxBytes: 200 * 1024 * 1024,
  maxSeconds: 60,
  minSeconds: 2,
  extensions: ['mp4', 'mov', 'webm', 'm4v'],
  analysisFps: 30,
};
