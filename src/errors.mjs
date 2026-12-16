// 利用者（AI・画面）にそのまま返してよいエラー。文面は待受口で、選んでいる言語にする
export class UserError extends Error {
  constructor(key, params = {}, status = 400) {
    super(key);
    this.key = key;
    this.params = params;
    this.status = status;
  }
}

export const fail = (key, params, status) => {
  throw new UserError(key, params, status);
};
