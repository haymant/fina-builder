use fina_tauri::mcp_commands::split_unified_mcp_tool_name;

#[test]
fn renderer_fina_mcp_call_contract_routes_nip_and_scraper_namespaces() {
    assert_eq!(
        split_unified_mcp_tool_name("nip__get_event").unwrap(),
        ("nip", "get_event")
    );
    assert_eq!(
        split_unified_mcp_tool_name("scraper__workers__list").unwrap(),
        ("scraper", "workers__list")
    );
}

#[test]
fn renderer_fina_mcp_call_contract_rejects_unqualified_unknown_and_empty_tools() {
    assert!(split_unified_mcp_tool_name("get_event").is_err());
    assert!(split_unified_mcp_tool_name("other__get_event")
        .unwrap_err()
        .contains("Unknown unified MCP namespace"));
    assert!(split_unified_mcp_tool_name("nip__").is_err());
}
