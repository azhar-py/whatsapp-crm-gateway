'use strict';

/** An expected failure, safe to show to API callers. */
class GatewayError extends Error {
  constructor(status, code, message) {
    super(message);
    this.name = 'GatewayError';
    this.status = status;
    this.code = code;
  }
}

module.exports = { GatewayError };
