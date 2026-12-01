dataset = xdr_data
| filter event_type = PROCESS and event_sub_type = PROCESS_START and action_process_image_name = "mshta.exe"
