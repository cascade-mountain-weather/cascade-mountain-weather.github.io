# Used by scripts/post_editor.py: stays open and builds SOURCE into DEST each time it reads a line. Answers "ok" or the error.
require 'jekyll'

source, dest = ARGV
out = $stdout.dup
$stdout.reopen(File::NULL)   # only the answers go to the editor
out.sync = true

while $stdin.gets
  begin
    config = Jekyll.configuration('source' => source, 'destination' => dest, 'plugins' => [], 'quiet' => true,
                                  'unpublished' => true, 'future' => true, 'disable_disk_cache' => true)
    Jekyll::Site.new(config).process
    out.puts 'ok'
  rescue StandardError, SyntaxError => e
    out.puts e.message.gsub(/\s+/, ' ')
  end
end
