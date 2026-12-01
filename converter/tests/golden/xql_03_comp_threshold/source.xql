config case_sensitive = false
| config timeframe = 24h
| dataset = xdr_data
| filter event_type = PROCESS and event_sub_type = PROCESS_START and action_process_image_name = "psexec.exe"
| comp count_distinct(agent_hostname) as hosts, count() as runs by actor_effective_username
| filter hosts > 5
| sort desc hosts
| limit 50
