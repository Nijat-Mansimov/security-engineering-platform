config case_sensitive = true
| dataset = xdr_data
| filter event_type = NETWORK and action_network_protocol = TCP and action_remote_port in (4444, 1337)
| fields agent_hostname, action_remote_ip, action_remote_port
