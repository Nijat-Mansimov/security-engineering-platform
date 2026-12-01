config case_sensitive = false
| dataset = xdr_data
| filter event_type = PROCESS and event_sub_type = PROCESS_START and action_process_image_name = "rclone.exe"
| dedup agent_hostname by desc _time
| fields agent_hostname as host, action_process_image_command_line
