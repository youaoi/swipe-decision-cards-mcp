// 利用者（AI・画面）にそのまま返してよいエラー
export class UserError extends Error {
  constructor(message, status = 400, details = undefined) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

export const fail = (message, status, details) => {
  throw new UserError(message, status, details);
};
