/** In-memory access token (never persisted). Shared by the auth provider and the API client. */
let accessToken: string | null = null;

export const getAccessToken = () => accessToken;
export const setAccessToken = (token: string | null) => {
  accessToken = token;
};
