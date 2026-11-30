export class AppError extends Error {
  constructor(message, status = 400, { code, errors } = {}) {
    super(message)
    this.status = status
    this.code = code
    this.errors = errors
  }
}
