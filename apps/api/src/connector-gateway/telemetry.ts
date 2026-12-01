/** Names the service before the shared telemetry bootstrap runs (first import of the gateway). */
process.env.OTEL_SERVICE_NAME ??= 'sep-connector-gateway';
import '../telemetry';
