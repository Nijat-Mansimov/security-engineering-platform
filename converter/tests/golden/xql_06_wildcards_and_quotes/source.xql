config case_sensitive = false
| dataset = xdr_data
| filter event_type = PROCESS and event_sub_type = PROCESS_START
| filter action_process_image_path = "*\temp\*" and action_process_image_command_line contains """-c \"iex"""
