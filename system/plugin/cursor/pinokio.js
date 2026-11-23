module.exports = {
  title: "Cursor",
  link: "https://cursor.com",
  icon: "cursor.jpeg",
  description: "The AI Code Editor",
  launch_type: "desktop",
  run: [{
    when: "{{which('cursor')}}",
    method: "exec",
    params: {
      message: "cursor .",
      path: "{{args.cwd}}"
    }
  }, {
    // Cursor's own link for a prompt: it puts the request in the chat box, and
    // the user sends it. Cursor never runs a prompt from a link by itself.
    when: "{{which('cursor') && args.prompt}}",
    method: "uri.open",
    params: {
      uri: "cursor://anysphere.cursor-deeplink/prompt",
      params: {
        text: "{{args.prompt}}"
      }
    }
  }, {
    when: "{{!which('cursor')}}",
    method: "notify",
    params: {
      html: "Cursor is not installed. Click to visit the Cursor homepage to download",
      href: "https://cursor.com",
      target: "_blank"
    }
  }]
}
