"""Exercise offline edits, the conflict UI and the account switch on the published MeZol screen."""
from playwright.sync_api import TimeoutError as BrowserTimeout


def shopping_screen(context, origin, key):
    page = context.new_page()
    page.set_default_timeout(14000)
    page.goto(origin + "/#today", wait_until="domcontentloaded", timeout=20000)
    page.locator('[data-a="item"][data-v="' + key + '"]').wait_for(timeout=26000)
    return page


def check_offline_and_switch(browser, build, a, a2, ids, trip, origin, login, result):
    checks = result["checks"]
    context = a.context
    result["phase"] = "open published shopping list"
    ui = shopping_screen(context, origin, "qa-a")
    ui.locator('[data-a="item"][data-v="qa-a"]').click()
    assert ui.locator(".counter b").inner_text() == "3", "Unexpected initial quantity on shopping screen"
    ui.evaluate("""async build => {
      const c=await import('/releases/'+build+'/household/cloud.js');
      globalThis.meZolOfflineServices = await c.firebaseServices();
      await meZolOfflineServices.dbApi.disableNetwork(meZolOfflineServices.db);
    }""", build)
    result["phase"] = "store a quantity edit offline"
    try:
        context.set_offline(True)
        ui.locator('[data-a="qty"][data-v="up"]').click()
        assert ui.locator(".counter b").inner_text() == "4", "Offline quantity did not increase"
        local_edit = ui.evaluate("""uid => {
          const entry=JSON.parse(localStorage.getItem('mezol:household:user:'+uid));
          return !navigator.onLine && entry.dirty && entry.local.today['qa-a']===4;
        }""", ids["a"])
        assert local_edit, "Offline quantity not persisted on the client"
        checks["actual_list_quantity_edit_persisted_offline"] = True
        # Keep the unsent local envelope, as when a shopper closes the tab offline.
        ui.close()
        result["phase"] = "write a competing change from the online client"
        remote_change = a2.evaluate("""async () => {
          const v=await meZolQA.adapter.fetch(), next=meZolQA.model.copy(v.state);
          next.today['qa-a']=5;
          next.todaySubstitutes={'qa-a':['מוצר מקור לבדיקה']};
          await meZolQA.adapter.write(v.state,next,v.revision);
          return (await meZolQA.adapter.fetch()).state.today['qa-a'];
        }""")
        assert remote_change == 5, "Online quantity edit missing"
    finally:
        context.set_offline(False)
    result["phase"] = "view and resolve the quantity conflict"
    ui = context.new_page()
    ui.goto(origin + "/#account", wait_until="domcontentloaded", timeout=22000)
    ui.evaluate("""async build => {
      const cloud=await import('/releases/'+build+'/household/cloud.js');
      globalThis.meZolOfflineServices=await cloud.firebaseServices();
    }""", build)
    resolve = ui.locator('[data-a="resolve"][data-v="local"]')
    try:
        resolve.wait_for(timeout=16000)
    except BrowserTimeout:
        retry = ui.locator('[data-a="syncRetry"]')
        if retry.is_visible():
            retry.click()
        resolve.wait_for(timeout=13000)
    still_remote = a2.evaluate("async () => (await meZolQA.adapter.fetch()).state.today['qa-a']")
    assert still_remote == 5, "Unexpected server write before the conflict was resolved"
    checks["conflicting_quantity_required_a_choice_on_live_account_screen"] = True
    resolve.click()
    ui.get_by_text("הנתונים מסונכרנים לחשבון", exact=True).wait_for(timeout=22000)
    restored = a2.evaluate("""async trip => {
      const {state}=await meZolQA.adapter.fetch();
      return {qty:state.today['qa-a'], accepted: state.todaySubstitutes?.['qa-a']?.[0],
              receipt:state.logs.some(x=>x.id===trip)};
    }""", trip)
    assert restored == {"qty": 4, "accepted": "מוצר מקור לבדיקה", "receipt": True}, "Resolved data did not round-trip"
    checks["user_selected_quantity_and_other_clients_substitute_marker_and_receipt_preserved"] = True
    result["phase"] = "change accounts on one browser and return"
    ui.locator('[data-a="logout"]').click()
    ui.wait_for_function("() => meZolOfflineServices.auth.currentUser===null", timeout=12000)
    b_same = login(browser, build, ids["b"], context)
    ui_b = shopping_screen(context, origin, "qa-b")
    assert ui_b.locator('[data-a="item"][data-v="qa-a"]').count() == 0, "A's item shown in B's list"
    ui_b.locator('[data-a="item"][data-v="qa-b"]').click()
    assert ui_b.locator(".counter b").inner_text() == "1", "Unexpected account B quantity"
    ui_b.close()
    b_same.evaluate("async () => await meZolQA.cloud.logout(meZolQA.services)")
    b_same.close()
    a_same = login(browser, build, ids["a"], context)
    ui_return = shopping_screen(context, origin, "qa-a")
    assert ui_return.locator('[data-a="item"][data-v="qa-b"]').count() == 0, "B's item shown on return to A"
    ui_return.locator('[data-a="item"][data-v="qa-a"]').click()
    assert ui_return.locator(".counter b").inner_text() == "4", "Resolved quantity missing after return"
    checks["live_shopping_list_separated_after_switch_and_restored_on_return"] = True
    ui_return.close()
    a_same.close()
    ui.close()
    result["phase"] = "complete"
