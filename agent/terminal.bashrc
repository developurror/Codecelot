# Codecelot terminal session defaults. The user's own bashrc is not
# read: HOME is the private agent volume, and a known prompt/history
# setup keeps sessions predictable inside the container.
PS1='\[\e[32m\]codecelot\[\e[0m\]:\w\$ '
HISTCONTROL=ignoredups
HISTSIZE=1000
HISTFILESIZE=2000
shopt -s histappend checkwinsize
PROMPT_COMMAND='history -a'
alias ls='ls --color=auto'
alias grep='grep --color=auto'
