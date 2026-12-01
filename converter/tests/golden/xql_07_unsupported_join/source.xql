config case_sensitive = false
| dataset = xdr_data
| join type = inner (dataset = xdr_data | fields agent_id) as x x.agent_id = agent_id
