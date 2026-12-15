-- Controls the Terminal tab attached to a tty.
--
-- osascript terminal.applescript type /dev/ttysNNN "<text>"
--   Types the text and submits it. Prints "ok", or "notab".
--   The caller supplies the text already cleaned. The text is typed first and the carriage
--   return that submits it is sent separately: Claude Code reads a carriage return that
--   arrives in the same burst as the text as part of a paste, which adds a line instead of
--   submitting. The line feed do script appends after each write lands in the input box
--   harmlessly (trailing whitespace is dropped from the text, and the box is empty after
--   submission).
--
-- osascript terminal.applescript close /dev/ttysNNN
--   Closes the tab if it holds only login and a shell, which ends the shell. Terminal's
--   dictionary lists each tab as a window of its own, so closing that window closes only this
--   tab; the real window's other tabs stay open. Never types "exit": whether a tab closes when
--   its shell exits is a profile setting, and its default leaves "[Process completed]".
--   Prints "closed", "busy:<processes>", "shared" (listed with other tabs, left open) or "notab".
--
-- osascript terminal.applescript screen /dev/ttysNNN
--   Prints the last 6,000 characters of the tab's text, or "notab".
--
-- osascript terminal.applescript keys /dev/ttysNNN "<keys>"
--   Writes the keys once. do script always follows them with a line feed, which Claude Code's
--   menus read as Enter, so each write is one step that ends in Enter. Prints "ok" or "notab".
--
-- osascript terminal.applescript titles
--   Prints one line per tab: its tty, a tab character, then its custom title.
--
-- osascript terminal.applescript settitles /dev/ttysNNN "<title>" [/dev/ttysMMM "<title>"...]
--   Sets each tab's custom title and shows it. Tabs not found are skipped. Prints "ok".
--   Claude Code writes the same custom-title slot, so a title set here lasts until Claude Code
--   next sets one. See design/concepts/tab-marking.md.
--
-- osascript terminal.applescript new "<directory>" "<tty>,<tty>..." [<claude argument>...]
--   Starts claude in the directory, with each argument shell-quoted, in a new tab. The second
--   argument lists the live sessions' ttys, comma-separated, or is empty. The tab joins the window
--   holding the one of those tabs that comes first in Terminal's window order (the selected tab of
--   the frontmost window with a session), or the frontmost window when none of them is in Terminal.
--   See design/concepts/session-starting.md, criterion 1b. The tab opens behind: the tab that was
--   selected stays selected, in that window and in the window that was in front.
--   When macOS opens windows as tabs (AppleWindowTabbingMode "always"), a window from do script is
--   a tab already, and Terminal is not brought to the front: prints "tab:merged".
--   Otherwise Terminal's dictionary cannot make a tab, so Terminal is brought forward and Cmd-T is
--   pressed through System Events (needs Accessibility permission); the new tab is found by its new
--   tty, and the application that was in front is brought back: prints "tab". If no new tab
--   appears, nothing is typed into an existing tab and a new window is opened: prints "window"
--   (Terminal had no window) or "window:notab:<System Events error, if any>".
--   The caller has checked the directory exists.
on run argv
  set action to item 1 of argv
  if action is "titles" then return tabTitles()
  if action is "settitles" then return setTitles(argv)
  set target to item 2 of argv
  if action is "new" then
    set cmd to "cd " & quoted form of target & " && claude"
    set AppleScript's text item delimiters to ","
    set near to text items of (item 3 of argv)
    set AppleScript's text item delimiters to ""
    repeat with i from 4 to count of argv
      set cmd to cmd & " " & quoted form of (item i of argv)
    end repeat
    return startSession(cmd, near)
  end if
  set shells to {"login", "-zsh", "zsh", "-bash", "bash", "-sh", "sh", "-fish", "fish"}
  tell application "Terminal"
    repeat with w in windows
      repeat with t in tabs of w
        if tty of t is target then
          if action is "type" then
            do script (item 3 of argv) in t
            delay 0.4
            do script (ASCII character 13) in t
            return "ok"
          else if action is "screen" then
            set h to history of t
            set n to count of h
            if n > 6000 then set h to text (n - 5999) thru n of h
            return h
          else if action is "keys" then
            do script (item 3 of argv) in t
            return "ok"
          else if action is "close" then
            set procs to processes of t
            repeat with p in procs
              if shells does not contain (p as text) then
                set AppleScript's text item delimiters to ", "
                return "busy:" & (procs as text)
              end if
            end repeat
            -- Never seen, but closing a window with several tabs would close the others too.
            if (count of tabs of w) is not 1 then return "shared"
            close w
            return "closed"
          end if
        end if
      end repeat
    end repeat
  end tell
  return "notab"
end run

on startSession(cmd, near)
  -- With macOS set to prefer tabs always, a new Terminal window opens as a tab of the front one.
  set tabbing to ""
  try
    set tabbing to do shell script "defaults read -g AppleWindowTabbingMode"
  end try
  tell application "Terminal"
    -- The new tab is opened behind: whichever tab you were in stays selected, so typing carries on
    -- there. Terminal lists each tab as a window, front to back, so the front one is the selected tab.
    set prevId to missing value
    if (count of (windows whose visible is true)) > 0 then set prevId to id of (first window whose visible is true)
    -- Both ways of making a tab use the front window, so the window holding the sessions is brought
    -- forward first, through its tab that comes first in Terminal's order. Raising a tab does not
    -- bring Terminal in front of another application (measured 16-12-2026).
    set nearId to missing value
    repeat with w in (windows whose visible is true)
      if near contains {(tty of tab 1 of w) as text} then
        set nearId to id of w
        exit repeat
      end if
    end repeat
    if nearId is not missing value then set index of window id nearId to 1
    if tabbing is "always" then
      do script cmd
      my putBack(nearId, prevId)
    end if
  end tell
  -- do script does not bring Terminal to the front, so nothing else needs restoring. Measured on
  -- 24-11-2026: the front application stayed in front for 8 seconds after a start; an earlier watcher
  -- that restored it whenever Terminal came forward was itself what brought Terminal forward.
  if tabbing is "always" then return "tab:merged"
  tell application "Terminal"
    -- Terminal lists every native tab as its own window, so a tab is recognised by a new tty.
    set ttysBefore to {}
    repeat with w in windows
      repeat with t in tabs of w
        set end of ttysBefore to (tty of t)
      end repeat
    end repeat
    if (count of (windows whose visible is true)) is 0 then
      do script cmd
      return "window"
    end if
  end tell
  -- Cmd-T needs Terminal in front, so the application in front now is brought back afterwards.
  set prevApp to frontBundle()
  tell application "Terminal" to activate
  -- activate returns before Terminal is frontmost; a key press sent sooner goes to another app.
  repeat 30 times
    if frontmost of application "Terminal" then exit repeat
    delay 0.1
  end repeat
  set why to ""
  try
    tell application "System Events" to keystroke "t" using command down
  on error e
    set why to e
  end try
  tell application "Terminal"
    repeat 20 times
      repeat with w in windows
        repeat with t in tabs of w
          if ttysBefore does not contain {(tty of t) as text} then
            do script cmd in t
            my putBack(nearId, prevId)
            my restoreFront(prevApp)
            return "tab"
          end if
        end repeat
      end repeat
      delay 0.1
    end repeat
    my putBack(nearId, prevId)
    do script cmd
  end tell
  restoreFront(prevApp)
  return "window:notab:" & why
end startSession

-- Selects again the tab that was selected in the window the new tab joined, in place of the new
-- tab, then the tab that was in front before, which brings its window back to the front.
on putBack(nearId, prevId)
  tell application "Terminal"
    try
      if nearId is not missing value then set index of window id nearId to 1
    end try
    try
      if prevId is not missing value then set index of window id prevId to 1
    end try
  end tell
end putBack

-- The bundle id of the frontmost application, read without Apple Events, so no permission is asked.
on frontBundle()
  try
    return do shell script "lsappinfo info -only bundleid \"$(lsappinfo front)\" | sed -n 's/.*=\"\\(.*\\)\"$/\\1/p'"
  end try
  return ""
end frontBundle

-- Brings back the application that was in front before Terminal was activated for Cmd-T, with
-- open -b, which needs no permission.
on restoreFront(prevApp)
  if prevApp is "" or prevApp is "com.apple.Terminal" then return
  do shell script "open -b " & quoted form of prevApp
end restoreFront

on tabTitles()
  set out to ""
  tell application "Terminal"
    repeat with w in windows
      repeat with t in tabs of w
        set out to out & (tty of t) & (character id 9) & (custom title of t) & linefeed
      end repeat
    end repeat
  end tell
  return out
end tabTitles

on setTitles(argv)
  tell application "Terminal"
    repeat with i from 2 to (count of argv) - 1 by 2
      set target to item i of argv
      repeat with w in windows
        repeat with t in tabs of w
          if tty of t is target then
            set custom title of t to item (i + 1) of argv
            set title displays custom title of t to true
          end if
        end repeat
      end repeat
    end repeat
  end tell
  return "ok"
end setTitles
