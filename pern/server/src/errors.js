/** An error whose message is a plain sentence for the user. Anything else becomes a general 500 answer. */
export class UserError extends Error {
  constructor(status, message) {
    super(message);
    this.name = "UserError";
    this.status = status;
  }
}
