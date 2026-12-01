config case_sensitive = false
| dataset = xdr_data
| filter event_type = ENUM.PROCESS and event_sub_type = ENUM.PROCESS_START
| filter action_process_image_name = "powershell.exe" and (action_process_image_command_line contains "-enc " or action_process_image_command_line contains "-encodedcommand")
