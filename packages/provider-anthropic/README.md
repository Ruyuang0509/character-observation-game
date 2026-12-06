# Anthropic provider budgeting

## Private repair permit bound

`ANTHROPIC_REPAIR_BOUND_VERSION` uses one fixed repair allowance,
`ANTHROPIC_REPAIR_BYTE_CAP = 1,024`, for every supported model and repair
kind. The allowance bounds the UTF-8 byte difference between the complete
request JSON with and without the private repair message for the same context
and transport variant. That difference includes the comma, message frame, and
JSON escapes.

The shared permit calculation starts from the verified request body without the
private repair text. A truncation retry first adds its fixed retry message and
doubles the output limit. The calculation then adds the 1,024-byte repair
allowance and the versioned 4,096-token framing allowance.

The repair body is associated with its permit and settlement only by the frozen
body digest. The server cannot prove how many bytes a tampered client actually
sends. The 4,096 framing allowance is an explicit assumption, not proof of a
provider-wide maximum. A model without evidence supporting that assumption
must not receive paid permits.
