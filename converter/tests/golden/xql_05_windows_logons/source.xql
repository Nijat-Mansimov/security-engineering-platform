config case_sensitive = false
| dataset = microsoft_windows_raw
| filter event_id = 4624 and LogonType in (2, 10)
| comp count() as logons by TargetUserName, computer_name
| filter logons > 3
